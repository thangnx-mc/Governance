# GOV-P2-2.6-EDGE-PRODUCTION-SETUP — Permanent Edge Registration & Daily-Use Verification

## 1. Task Metadata & Baseline

- **Task ID:** `GOV-P2-2.6-EDGE-PRODUCTION-SETUP`
- **Phase:** `P2 — Component Integration`
- **Baseline Commit:** `26c7f6bde7b74e6073d047be7abeb3e91dbd57d8` (`HEAD == origin/main`, clean working tree)
- **Target Browser:** Microsoft Edge Stable (`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`, `158.0.4370.61`)
- **Status:** **`BLOCKED — PREREQUISITE MISSING (EXTENSION NOT INSTALLED IN REAL EDGE PROFILE)`**

---

## 2. Read-Only Preflight Findings (`[VERIFIED]`)

| Check | Observed State | Notes |
| --- | --- | --- |
| Edge executable & version | `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` (`158.0.4370.61`) | Compatible |
| Edge user profiles | `Default` (`%LOCALAPPDATA%\Microsoft\Edge\User Data\Default`) | `13` `msedge.exe` processes currently running (untouched) |
| Installed Governance Extension in real Edge profile | **NOT INSTALLED** | Inspected `Preferences` and `Secure Preferences` in `Default`: no entry matching `Governance` or `browser-extension` |
| `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` | `False` (absent) | Clean |
| `HKLM\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` | `False` (absent) | Clean |
| Edge policies (`HKLM`/`HKCU\SOFTWARE\Policies\Microsoft\Edge`) | `False` (absent) | `NativeHostsExecutablesLaunchDirectly` absent; `.cmd` launcher (`governance-broker-host.cmd`) is compatible |
| Production credential (`%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json`) | `False` (not provisioned) | Untouched |
| Broker PET startup script (`implementation/broker/bin/start-broker-with-pet.js`) | Present | Loads DPAPI PET credential into Broker process only; requires `BROKER_API_TOKEN` & `BROKER_OWNER_TOKEN` in Broker env |

---

## 3. Blocker Analysis

1. **Missing Prerequisite:** The Governance Browser Extension (`implementation/browser-extension`) is **not** installed in the user's real Microsoft Edge `Default` profile.
2. **Why Agent Cannot Force-Install It Safely:**
   - Edge is currently running (`13` `msedge.exe` processes), holding the `Default` profile lock and `Secure Preferences` HMAC state.
   - Injecting unpacked extensions into a live user profile or killing/restarting the user's personal Edge session violates scope guardrails (*"Preserve all unrelated existing Edge processes and user configuration"* and *"Do not assume the temporary test profile or previous test registration is the production configuration"*).
3. **Stopped Before Mutations:** Per Sections 4 and 10, execution stopped cleanly after preflight without creating `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json`, without writing `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge`, and without modifying Edge or Broker state.

---

## 4. Required Owner Action to Unblock

1. Open Microsoft Edge (`Default` profile) -> navigate to `edge://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `C:\PROJECT\Governance\implementation\browser-extension`.
4. Confirm the extension (`Governance Broker Bridge (Read-Only)`) is **Enabled**, note its **Extension ID**, and re-run `GOV-P2-2.6-EDGE-PRODUCTION-SETUP`.

---

## 5. Changed-File Inventory

- Created:
  - `reports/agentloop/GOV-P2-2.6-EDGE-PRODUCTION-SETUP.md`
- No source files, Registry keys, Edge profiles, or credential files were modified.
