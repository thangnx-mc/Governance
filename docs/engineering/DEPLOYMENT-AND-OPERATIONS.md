# Governance — Deployment & Operations

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Windows Installation & User-Controlled Auto-Update (`ODD-06` Owner Decided)

*(Supersedes Portable ZIP + PowerShell Installer and MSIX / WinGet Package for V1. WinGet may be considered only as a future distribution channel. Concrete installer/updater tooling depends on the unresolved `ODD-01` `Electron vs. Tauri` host selection.)*

- **Installation Experience (`Governance-Setup.exe`):**
  1. User downloads `Governance-Setup.exe`.
  2. User double-clicks the installer.
  3. Installer automatically installs and configures the application.
  4. Installer creates required shortcuts and application entries.
  5. User launches and uses Governance without manually extracting ZIP archives or executing PowerShell scripts.
- **User-Controlled In-App Auto-Update Experience:**
  1. Governance checks for available application updates (supporting manual update checks as well).
  2. When a newer version is available, the UI informs the user.
  3. The user decides whether to **update**, **postpone**, or **skip** the update (no forced updates without an explicitly approved policy).
  4. After user authorization, Governance downloads the update in the background.
  5. The downloaded package is verified for integrity and authenticity before installation (never trust an unverified update package).
  6. Once ready, the UI presents a **`Restart to Update`** action.
  7. The update is applied via staging during a controlled restart (never modifying actively in-use executable files).
  8. If installation or startup validation fails, the updater rolls back to the previous working version.
- **Installation Scope, Privileges & Directory Separation:**
  - **Per-User Default:** Installs per-user under `%LOCALAPPDATA%\Programs\Governance\` by default, avoiding unnecessary Administrator/UAC elevation for normal installation and user-controlled updates (machine-wide install is not required for V1).
  - **Writable Staging & External User Data:** Update staging lives in `%LOCALAPPDATA%\Governance\updates\staging\`. All user data, workspace files, `governance.db` (SQLite WAL), `settings.json`, `secrets/*.dpapi.json`, `audit/*.jsonl`, `evidence/`, and `backups/` live under `%LOCALAPPDATA%\Governance\` strictly outside replaceable application binaries and protected from update replacement or deletion.
- **Cryptographic Authenticity, Key Lifecycle & Rollback Recovery:**
  - **Authenticity (Not Hash Alone):** Verify downloaded packages using a trusted cryptographic signing mechanism (Authenticode code signing and/or pinned Ed25519/RSA publisher signing key); **SHA-256 hash verification alone is never treated as proof of publisher authenticity**.
  - **Key Rotation, Expiry & Revocation:** Support overlapping trusted key rings for rotation, fail closed on expired or revoked certificates/keys, and support manual recovery via a freshly signed `Governance-Setup.exe`.
  - **Interrupted Updates & Failed Restarts:** Use an atomic staged update transaction log, safely discard interrupted partial downloads, never modify in-use executables, validate startup health after restart, and automatically roll back to the previous working version on failure.
- **Direct Launch:** Opens directly into the chat-centric Workspace shell; provider health checks and optional MCP channels initialize asynchronously.

## 2. Local MCP + On-Demand Tunnel Operations (`ODD-03` Decided)

- **Local-Only Mode:** Loopback stdio/HTTP MCP runs locally on `127.0.0.1` with zero Internet exposure.
- **On-Demand Remote Mode (ChatGPT Web via Owner-Managed Tunnel):**
  1. Owner starts Windows PC.
  2. Owner starts Governance Local Runtime / MCP Server (loopback `127.0.0.1`).
  3. Owner starts the Owner-managed secure tunnel (preferred candidate: **Cloudflare Tunnel**).
  4. ChatGPT Web connects over HTTPS + OAuth 2.1 PKCE (tunnel is transport-only; never substitutes for MCP OAuth).
  5. MCP requests execute locally against the Owner's workspace; Mode A requests fail closed with `APP_OFFLINE` if the Desktop App Execution Gateway (`9`) is offline.
  6. Owner stops the MCP Server and tunnel when finished (**not 24/7**).
- **Offline & Interrupted-Request Behavior:** When the PC is off/sleeping/disconnected or the MCP Server/tunnel is stopped, ChatGPT Web receives an explicit unavailable/connection error (no fabricated results, no remote execution assumed). Graceful shutdown drains/cancels in-flight work, terminates supervised Job Object children, and flushes WAL/audit state; tunnel drops fail in-flight requests cleanly without partial corruption.
- **No Hidden Billing & Tunnel Transport Clarification:** Direct MCP has **no cloud-hosted compute, Gateway, database, queue, or persistent application state**. Remote access still depends on Internet connectivity and the selected tunnel provider's transport infrastructure, whereas local-only operation does not require a tunnel. Cloudflare Tunnel availability, account requirements, ChatGPT Web OAuth/SDK/Access compatibility, and free-plan limits must be verified in Phase 1 rather than assumed; any option introducing recurring paid cost requires explicit Owner approval.
