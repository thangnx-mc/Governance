# Governance — Configuration & Secrets Management

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Component Covered:** `18. Configuration & Secrets Management`

---

## 1. Configuration Separation

- **Non-Sensitive Settings (`settings.json`):** UI layout preferences, active workspace ID, provider adapter bindings, role assignments (`Orchestrator`, `Executor`), default command timeouts, Owner-configured `allowedDocRoots`, immutable validation profile manifests (`manifestHash`), `globalDefaultPermissionMode` (`Auto` on first install; applies only to newly created chats), and permission policy profiles. Configured exclusively via **Settings** or contextual drawers (or Owner-authorized config) — never fixed cards on the primary chat screen. Per-chat permission modes (`REVIEW` | `AUTO` | `TURBO`) are persisted separately per session in `governance.db` (never a single shared mutable permission-mode variable).
- **Sensitive Secrets (`secrets/*.dpapi.json`):** Provider API keys, OAuth signing secrets, refresh tokens, and any Owner-managed tunnel credentials/tokens (e.g., Cloudflare Tunnel token if used).

## 2. Secret Protection Invariants

1. **DPAPI Encryption + Restrictive NTFS ACLs:** Every secret file is encrypted using Windows DPAPI (`CurrentUser`) and protected with an explicit NTFS ACL granting `FullControl` only to the Owner SID and `SYSTEM`.
2. **In-Memory Only:** Plaintext secrets are decrypted strictly in-memory inside the adapter or MCP auth layer when needed and never written to SQLite, `settings.json`, logs, or evidence.
3. **Sanitized Child Environments:** Supervised terminal processes (`10`) and CLI agent processes receive an explicit allowlisted environment — Governance secrets are stripped.
4. **Deterministic Redaction:** All log sinks, terminal evidence exporters, and MCP responses run secret-pattern redaction before output.
