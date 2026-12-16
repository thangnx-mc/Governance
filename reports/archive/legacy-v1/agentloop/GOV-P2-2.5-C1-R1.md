# GOV-P2-2.5-C1-R1 — Exact ACL Rights Verification

## 1. Task Metadata & Baseline

- **Task ID:** `GOV-P2-2.5-C1-R1`
- **Baseline Commit:** `4a8e6f55337384bf50a7637a9000c3dfa9e1f8d2`
- **Status:** **`COMPLETE`** (exact ACL verification and negative Windows ACL tests verified; does not authorize permanent Edge registration or daily-use deployment).

---

## 2. Corrections Implemented

1. **Exact `FullControl` Check (`implementation/extension-host/src/dpapi.js`):**
   - Updated `verifyRestrictiveAcl()` so each permitted ACE must equal `FileSystemRights::FullControl` (`$r.FileSystemRights -ne $fullRight` -> `UnexpectedRights:$sid`), rather than merely containing `FullControl` via bitmask `-band`.
   - Preserved protected DACL (`AreAccessRulesProtected: true`), exact two-SID policy (`CurrentUser` + `NT AUTHORITY\SYSTEM` `S-1-5-18`), `Allow`-only rules, zero duplicate ACEs, and zero unexpected SIDs.
2. **Negative Windows ACL Tests (`implementation/extension-host/test/host.test.js`):**
   - Verified real Windows ACL rejection (`ACL_VERIFICATION_FAILED`) for:
     - `CurrentUser` ACE with reduced rights (`Read`).
     - `SYSTEM` (`S-1-5-18`) ACE with reduced rights (`Read`).
     - Missing `SYSTEM` (`S-1-5-18`) ACE.
     - Missing `CurrentUser` ACE.
     - Unexpected SID (`S-1-5-32-545`) and `Deny` rule.
   - Confirmed safe cleanup/disposal in `finally` by restoring `CurrentUser` DACL via `applyRestrictiveAcl()` (permitted because `CurrentUser` owns the file -> `WRITE_DAC`) before `revokePetCredential()`.
   - **Empirical Windows `.NET` ACL Note:** Adding an extra bit above `FileSystemRights::FullControl` (`0x1F01FF`, e.g. `0x10000000`, `0x20000000`, `0x02000000`) is rejected by .NET `System.Security.AccessControl.FileSystemRights` enum validation because `FullControl` already encompasses all valid `FileSystemRights` bits.

---

## 3. Regression & Verification Results (`[VERIFIED]`)

| Suite | Command | Exit Code | Result |
| --- | --- | --- | --- |
| Extension Host + DPAPI + Exact ACL | `node --test test\host.test.js` (`implementation/extension-host`) | `0` | **`17/17 PASS`** (`0` fail, `0` skipped, `31157.3677 ms`) |
| Browser Extension | `node --test test\extension.test.js` (`implementation/browser-extension`) | `0` | **`10/10 PASS`** (`0` fail, `0` skipped, `190.5463 ms`) |
| Broker EF51 | `node test\ef51.test.js` (`implementation/broker`) | `0` | **`7/7 PASS`** (`0` fail, `0` skipped, `1773.7085 ms`) |
| Broker Phase 1 | `node test\phase1.test.js` (`implementation/broker`) | `0` | **`31/31 PASS`** (`"ok": true`, `P1-01`..`P1-16`, `EF-1`..`EF-4.4.1`) |

- Real user credential store confirmed untouched (`Test-Path "$env:LOCALAPPDATA\Governance\credentials"` -> `False`); zero permanent Edge registration, policy, or Broker changes.

---

## 4. Changed-File Inventory

- Modified:
  - `implementation/extension-host/src/dpapi.js`
  - `implementation/extension-host/test/host.test.js`
- Created:
  - `reports/agentloop/GOV-P2-2.5-C1-R1.md`
