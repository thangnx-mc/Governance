# GOV-P2-2.0-C1 — Security Claims & Native Messaging Threat Model Correction

## 1. Task Metadata & Frozen Baseline

- **Task ID:** `GOV-P2-2.0-C1`
- **Profile:** `C — Read-only Audit Correction`
- **Baseline Commit:** `ce37d902decfe6bc1e77ee957d2bcb63101ce0b2` (`HEAD == origin/main`, clean working tree)
- **Target File Baseline Blob SHA:** `reports/agentloop/GOV-P2-2.0.md` — `ec53d392c2ed9b0dd895c22ac8916b194516317b`

---

## 2. Deliverables & Changed-File Inventory

| File | Change Summary |
| --- | --- |
| `reports/agentloop/GOV-P2-2.0.md` | Applied all 5 threat-model, credential-storage, `pet`-role, and comparison-fairness corrections while preserving Option 2 as `[PROPOSED]` recommendation and `VERIFIED` / `PROPOSED` / `NOT VERIFIED` classifications. |
| `reports/agentloop/GOV-P2-2.0-C1.md` | Created this correction report. |

---

## 3. Summary of Corrections Applied

1. **Native Messaging Trust Boundary (Section `4.1` & `1`, `3`, `5`):**
   - Replaced "OS security boundary" phrasing with **browser-enforced extension-origin authorization boundary**.
   - Documented what `allowed_origins` protects against (other extensions, ordinary web pages) and what it does **not** protect against (a compromised/malicious extension holding the authorized ID, and malicious local processes running under the same Windows user).
2. **CSRF & Confused Deputy (Section `4.2` & `1`, `3`):**
   - Removed absolute claims ("zero CORS, CSRF, or CSWSH surface", "Minimal browser risk").
   - Explained why ordinary web pages cannot directly invoke Native Messaging, analyzed the confused-deputy threat (malicious page or compromised content script inducing background SW actions), and specified strict component separation, JSON schema validation, operation allowlisting, payload limits, and rejection of arbitrary URLs, file paths, HTTP headers, and commands.
3. **Credential Storage & Lifecycle (Section `4.3`):**
   - Corrected any implication that environment variables or local config files are automatically secure.
   - Evaluated Windows DPAPI (`CurrentUser`) and restrictive NTFS ACLs without claiming either is an absolute boundary against same-user malware/processes; covered provisioning, rotation, revocation, accidental logging, and process exposure.
4. **Actual `pet` Role Permissions (`[VERIFIED]` in `broker.js:70, 219, 240, 246, 269, 356-358`, Section `4.4`):**
   - Documented that `pet` can read `/health`, `/tasks`, `/tasks/:id`, `/events` **and** mutate its own `pet` consumer cursor (`POST /consumers/pet/ack`, `POST /consumers/pet/resync`), while being blocked (`403`) from task lifecycle mutations and `owner`/`worker` privileges — explicitly distinguishing **read-only task access** from **read-only Broker state access**.
5. **Transport Comparison & Recommendation (Sections `3`, `6`, `8`):**
   - Preserved Option 2 as `[PROPOSED]` recommendation without claiming Options 1 or 3 are inherently insecure in every possible implementation.
   - Explicitly recorded Native Messaging residual risks/operational trade-offs and kept Chrome vs. Edge support and DPAPI/ACL storage as unresolved Owner decisions.

---

## 4. Acceptance Criteria (`AC-01`–`AC-08`) & Non-Modification Confirmation

- **`AC-01`–`AC-06`:** All corrections verified in `reports/agentloop/GOV-P2-2.0.md`; zero implementation, Broker source, registry, ACL, firewall, Windows account, env-var, credential, or Antigravity MCP config changes made.
- **`AC-07`:** `git diff --check` exited `0`.
- **`AC-08`:** Committed and pushed to `origin/main` with `HEAD == origin/main` and clean working tree verified in the handoff response.
