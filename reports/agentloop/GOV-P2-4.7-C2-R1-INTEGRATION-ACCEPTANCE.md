# GOV-P2-4.7-C2-R1 — Integration Acceptance & Production Pairing

- **Task ID:** GOV-P2-4.7-C2-R1 (Integration Acceptance)
- **Repository:** `C:\PROJECT\Governance` (`thangnx-mc/Governance`)
- **Branch:** `main`
- **Baseline Commit SHA:** `114f05c5e49d59355128c2b6adf95744a216accc` (`HEAD == origin/main`)
- **Previous Approved Correction:** `GOV-P2-4.7-C2-R1-C4` (`PASS — APPROVED`)
- **Completion Status:** `PARTIAL — OWNER ACTION REQUIRED`

> [!IMPORTANT]
> C2-R1 is **NOT** closed yet. Production pairing for **Opera GX (A2)**, persistence/reconnection checks (**A3**), and independent browser operation checks (**A4**) require interactive Owner actions in **Governance Desktop** and the Owner's live **Opera GX** profile (`opera://extensions`). Unexecuted production checks are explicitly marked `BLOCKED` or `NOT TESTED` — never `PASS`.

---

## 1. Baseline Commit & Environment

- **Repository / Branch:** `thangnx-mc/Governance` on `main`.
- **HEAD / `origin/main`:** `114f05c5e49d59355128c2b6adf95744a216accc` (verified equal).
- **Working Tree:** Clean except pre-existing untracked `implementation/broker/state/` (untouched).
- **C4 Report Present:** `reports/agentloop/GOV-P2-4.7-C2-R1-C4-SHARED-REGISTRY-MUTATION-PROTECTION.md` (`True`).
- **Installed Browsers:**
  - **Microsoft Edge:** `159.0.4402.55` (installed; background `msedge.exe --no-startup-window` running)
  - **Opera GX:** `141.0.6089.72` (installed; Owner's live interactive session running)
  - **Google Chrome:** NOT installed (`installed: false`)
  - **Mozilla Firefox:** NOT installed (`installed: false`)
- **Governance Processes at Baseline:** Neither Governance Broker nor Governance Desktop was running.
- **Desktop Installation Sync:** During A1 inspection, `%LOCALAPPDATA%\Governance\Desktop\implementation\extension-host\src\browser-pairing.js` was found out of sync with C4 (`D5FBF60F...` vs repo `9C9DEDD9...`). Ran the official installer (`implementation/desktop/packaging/install-desktop.ps1`) so Governance Desktop now runs the exact C4-approved build:
  - `browser-pairing.js`: **MATCH** (`9C9DEDD9633B534510BB338A20FCA1770AA699C583945A313C202DB06602D0B4`)
  - `packages/chromium/manifest.json`: **MATCH** (`D732F1203777E45A2573125473DAA15FCCA4A5E111F304BB659AD166387195ED`)
  - `packages/firefox/manifest.json`: **MATCH** (`41259231DC525B1969C0069EFC67AA6718060857C266224576DE3807E8FB1990`)
  - `GovernanceHost.exe`: **MATCH** (`D8B513A71045A76EDFAF6727AD2800ACC97E24B32E476C3B7B528ABEC0FFE3EE`)
  - `GovernanceConsole.exe`: **MATCH** (`E21D328B57B328BC35AE2A6AC0EB8B52188B681C7CC6DFDB550C63AEFF17F5DB`)

---

## 2. Before / After Microsoft Edge State

| Field | Before | After |
| --- | --- | --- |
| Installed Version | `159.0.4402.55` | `159.0.4402.55` (unchanged) |
| Native Messaging Status | `VERIFIED_OK` | `VERIFIED_OK` (unchanged) |
| Registry Key | `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` | Unchanged |
| Allowed Extension ID | `oedbgdahjdbpahemcfnmjcleccdhlgpi` | Unchanged |
| Manifest Path | `C:\Users\nguye\AppData\Local\Governance\native-messaging\com.governance.broker_bridge.edge.json` | Unchanged |
| Launcher Path | `C:\PROJECT\Governance\implementation\extension-host\bin\governance-broker-host.cmd` | Unchanged |
| Pairing State | `PAIRED_OFFLINE` (`paired: true`) | `PAIRED_OFFLINE` (`paired: true`, unchanged) |
| `pairedAt` | `2026-12-10T00:44:39.992Z` | `2026-12-10T00:44:39.992Z` (unchanged) |

Edge was **not** reset, unregistered, or re-paired.

---

## 3. Before / After Opera GX State

| Field | Before | After |
| --- | --- | --- |
| Installed Version | `141.0.6089.72` | `141.0.6089.72` (unchanged) |
| Native Messaging Status | `NOT_REGISTERED` | `NOT_REGISTERED` (awaiting Owner UI flow) |
| Registry Key | `HKCU\Software\Chromium\NativeMessagingHosts\com.governance.broker_bridge` (`NOT_REGISTERED`) | Unchanged |
| Pairing State | `UNPAIRED` (`paired: false`) | `UNPAIRED` (`paired: false`) |
| `pairedAt` | `null` | `null` |

No manual registry modifications were made and Opera GX's live profile was not altered programmatically.

---

## 4. Pairing Evidence (A2)

- **Microsoft Edge (Production):** Existing pairing remains valid (`VERIFIED_OK`, `paired: true`, `pairedAt: 2026-12-10T00:44:39.992Z`). Offline status (`PAIRED_OFFLINE`) reflects no active native host connection at inspection time, not an unpaired browser.
- **Opera GX (Production):** `BLOCKED — OWNER ACTION REQUIRED`. Real pairing must be initiated via the official Governance Desktop WPF UI (`Browser Extensions → Opera GX → Connect/Pair`) together with loading the unpacked extension in the Owner's live Opera GX profile (`opera://extensions`).
- **Distinction from C4 Runtime Tests:** In `GOV-P2-4.7-C2-R1-C4`, Opera GX (`140.0.6074.73` at the time) passed full isolated live runtime verification using a temporary profile and isolated Broker. That does **not** substitute for real production pairing in the Owner's live Opera GX profile (`141.0.6089.72`).

---

## 5. Persistence & Reconnection Results (A3)

| Check | Production Status |
| --- | --- |
| Close and reopen Governance Desktop → Opera GX remains paired | `NOT TESTED` (pending Owner A2) |
| Close and reopen Governance Desktop → Edge remains paired | `NOT TESTED` (baseline `PAIRED_OFFLINE` confirmed persisted across Desktop closed state) |
| Restart Opera GX → automatic reconnection | `NOT TESTED` (pending Owner A2) |
| Reload Opera GX Extension → automatic reconnection | `NOT TESTED` (pending Owner A2) |

---

## 6. Independent Browser Operation Results (A4)

| Scenario | Production Status |
| --- | --- |
| Edge running, Opera GX closed → Edge remains functional | `NOT TESTED` (pending Owner A2) |
| Opera GX running, Edge closed → Opera GX remains functional | `NOT TESTED` (pending Owner A2) |
| Both browsers running → both independently connected | `NOT TESTED` (pending Owner A2) |
| Restart one browser → its Extension reconnects automatically | `NOT TESTED` (pending Owner A2) |
| Reload one Extension → pairing remains valid | `NOT TESTED` (pending Owner A2) |
| Restart Desktop → both pairings remain persisted | `NOT TESTED` (pending Owner A2) |

---

## 7. PET & Extension Policy Regression Results (A5)

Read-only verification only (no production policies were toggled):
- **Broker Process:** Stopped at baseline; no production `policy.json` override file exists on disk under `implementation/broker/state/` or `%LOCALAPPDATA%\Governance\`, so default policy applies (`petEnabled: true`, `browserExtensionEnabled: true`).
- **Credential Separation:** Both `pet` (`pet-2026-12-08T0751-bcd2a1`) and `extension` (`ext-2026-12-09T2156-3ef217`) DPAPI credentials remain independently provisioned with distinct key IDs and unchanged file hashes. No Extension fallback to PET credentials occurs (verified in prior automated suites through C4).
- **Live Policy Toggle Checks Against Paired Opera GX:** `NOT TESTED` in production (read-only baseline task; not toggled per Section 4 A5 safety guidance).

---

## 8. Credential Preservation Evidence

All 4 DPAPI credentials and legacy `GovernanceLauncher.exe` verified unchanged before and after `install-desktop.ps1` sync (no secrets printed):

| Role / Artifact | Status | Key ID | SHA256 |
| --- | --- | --- | --- |
| `owner-token.dpapi.json` | `PROVISIONED` | `own-2026-12-09T1721-fdda04` | `4B4A322AA767541DC32B4BBE17703A6FD6DE8653A27CB17264E95688BEF04DCF` |
| `worker-token.dpapi.json` | `PROVISIONED` | `wrk-2026-12-09T1721-815c02` | `B4A2CAC3140AF60B1AD6F1B8387558CC4E4FC767072763491B3A92DD6473CEE0` |
| `pet-token.dpapi.json` | `PROVISIONED` | `pet-2026-12-08T0751-bcd2a1` | `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321` |
| `extension-token.dpapi.json` | `PROVISIONED` | `ext-2026-12-09T2156-3ef217` | `FFE04C1E587A424E05AB08DE14509C0CE5929FA4A42757FDD1D3F0C410CEAC45` |
| Legacy `GovernanceLauncher.exe` | Intact | — | `8D66D8E9673D917D697E4634898477A927A9B627ED01AAA2710849374E82AD04` |

---

## 9. Acceptance Test Matrix

| ID | Area | Verification Method | Status |
| --- | --- | --- | --- |
| A1-01 | Git baseline (`HEAD == origin/main`), clean tracked tree, C4 report | CLI | `PASS` |
| A1-02 | Edge installed (`159.0.4402.55`), `VERIFIED_OK`, existing pairing intact (`2026-12-10T00:44:39.992Z`) | CLI (`register-browser-host.js`, `browser-pairing.js`) | `PASS` |
| A1-03 | Installed Desktop synced to C4 (5/5 artifact SHA256 parity) | Official `install-desktop.ps1` + SHA256 | `PASS` |
| A1-04 | 4-role DPAPI credentials `PROVISIONED` & unchanged | `inspectRoleCredential()` + SHA256 | `PASS` |
| A2 | Opera GX production pairing via official Governance Desktop UI | Interactive WPF UI + `opera://extensions` | `BLOCKED` (Owner action required) |
| A3 | Pairing persistence & reconnection (Desktop restart, Opera GX restart, extension reload) | Interactive production runtime | `NOT TESTED` (pending A2) |
| A4 | Independent Edge / Opera GX operation (6 scenarios) | Interactive production runtime | `NOT TESTED` (pending A2) |
| A5-01 | Credential preservation & independent PET/Extension roles (read-only) | CLI + SHA256 | `PASS` |
| A5-02 | Live Broker health & active policy read via running Broker | Runtime | `NOT TESTED` (Broker currently stopped) |
| A6 | Redacted baseline evidence, hashes, before/after state recorded | Report | `PASS` |

---

## 10. Known Limitations

1. **Interactive UI & Live Profile Boundary:** Completing Opera GX production pairing requires interacting with the native WPF **Governance Desktop** UI and loading the unpacked extension into the Owner's live **Opera GX** profile (`opera://extensions`). Automated execution intentionally stops here to avoid altering user browser profiles or bypassing the supported UI flow.
2. **Broker Stopped at Baseline:** Governance Broker was not running during this read-only baseline check; it starts automatically when the Owner opens Governance Desktop.
3. **Google Chrome:** `NOT INSTALLED — MOCK TESTS ONLY`.
4. **Mozilla Firefox:** `NOT INSTALLED — RUNTIME UNVERIFIED`. Release and Beta require Mozilla-signed `.xpi` extensions.
5. **No Source Changes:** No application code was modified during this acceptance task.

---

## 11. Exact Owner Actions Required

1. **Open Governance Desktop** (now synced to C4 at `C:\Users\nguye\AppData\Local\Governance\Desktop`). Confirm Broker starts and shows healthy/ready.
2. **Load the unpacked extension in Opera GX:**
   - Open `opera://extensions` in Opera GX (`141.0.6089.72`).
   - Enable **Developer Mode**.
   - Click **Load unpacked** and select `C:\PROJECT\Governance\implementation\browser-extension\packages\chromium`.
   - Confirm no manifest errors or warnings appear.
3. **Pair Opera GX via the official Desktop UI:**
   - In Governance Desktop, navigate to **Browser Extensions**.
   - Locate **Opera GX** and click **Connect / Pair**.
   - Complete Owner confirmation if prompted.
   - Wait for Opera GX status to transition from `UNPAIRED` → `PAIRING_PENDING` → `PAIRED_CONNECTED`.
4. **Verify Persistence & Reconnection (A3):**
   - Close and reopen Governance Desktop → confirm **both Edge and Opera GX** remain paired (not `UNPAIRED`).
   - Restart Opera GX → confirm Opera GX reconnects automatically to `PAIRED_CONNECTED`.
   - Reload the Governance extension in `opera://extensions` → confirm it reconnects automatically without re-pairing.
5. **Verify Independent Browser Operation (A4):**
   - Edge running with Opera GX closed → Edge remains connected/functional.
   - Opera GX running with Edge closed → Opera GX remains connected/functional.
   - Both running simultaneously → both remain independently connected.
6. **Report back** the observed statuses/screenshots (or any error messages). We will then run read-only CLI checks (`register-browser-host.js all status`, `listBrowsersStatus()`, credential hash checks) and update this report to finalize C2-R1 acceptance.

---

## 12. Final Recommendation

**Do NOT close `GOV-P2-4.7-C2-R1` yet.** Keep status at **`PARTIAL — OWNER ACTION REQUIRED`** until the Owner completes the production Opera GX pairing (A2), persistence/reconnection checks (A3), and independent browser operation checks (A4), and read-only production evidence confirms both Edge and Opera GX are validly paired and intact.
