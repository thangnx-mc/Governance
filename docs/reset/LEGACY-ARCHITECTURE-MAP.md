# Legacy Architecture Map (`GOV-RESET-P0`)

**Owner:** Project Owner  
**Purpose:** Accurate map of the frozen legacy Governance Desktop v1 runtime and source architecture (`implementation/`).  
**Status:** `AUTHORITATIVE — FROZEN LEGACY REFERENCE`  
**Last Updated:** `2026-12-17`

---

## 1. Runtime & Process Topology (Frozen v1)

```text
Desktop Shortcut (Governance.lnk)
  └─> GovernanceHost.exe (.NET 10 WPF, headless coordinator)
        ├─ Validates Core files (server.js, broker.js, dpapi.js, browser-pairing.js)
        ├─ Spawns Node.js BFF: implementation/owner-console/src/server.js (127.0.0.1:5762)
        │    ├─ Exposes Named Pipe (CurrentUser+SYSTEM DACL) for single-use bootstrap auth
        │    ├─ broker-supervisor.js: sole Broker lifecycle owner + deferred .pending-updates applier
        │    └─ Spawns / adopts Broker: implementation/broker/src/broker.js (127.0.0.1:5761)
        │         └─ Persists state/tasks.json, state/policy.json, state/.broker.lock
        └─ Spawns GovernanceConsole.exe (.NET 10 WPF UI)
             └─ Uses Governance.Client.dll (Named Pipe auth + CSRF + localhost HTTP to BFF)

Optional External Clients:
  └─> Edge / Opera GX Extension (packages/chromium)
        └─> Native Messaging: governance-broker-host.cmd -> extension-host/src/host.js
              └─> Authenticated HTTP to Broker (127.0.0.1:5761) using DPAPI pet/extension roles
```

---

## 2. Exact Source Entry Points & Test Commands

| Component | Entry Point(s) | Primary Test Command(s) |
|---|---|---|
| **Broker** | `implementation/broker/src/broker.js`, `src/broker-mcp.js` | `node implementation/broker/test/phase1.test.js`<br>`node --test implementation/broker/test/ef51.test.js implementation/broker/test/pet-policy.test.js` |
| **Owner Console BFF & Legacy Launcher** | `implementation/owner-console/src/server.js`, `bin/launch-owner-console.js`, `packaging/GovernanceLauncher.cs` | `node --test implementation/owner-console/test/*.test.js` |
| **Native Desktop (.NET 10 WPF)** | `implementation/desktop/Governance.Desktop.sln` (`Governance.Host`, `Governance.Console`, `Governance.Client`), `packaging/install-desktop.ps1` | `dotnet test implementation/desktop/tests/Governance.Desktop.Tests/Governance.Desktop.Tests.csproj -c Release`<br>`node --test implementation/desktop/test/installer.test.js` |
| **Extension Host & DPAPI** | `implementation/extension-host/src/host.js`, `bin/manage-credential.js`, `bin/register-browser-host.js` | `node --test implementation/extension-host/test/browser-pairing.test.js implementation/extension-host/test/host.test.js` |
| **Browser Extension** | `implementation/browser-extension/src/background.js`, `packages/chromium/`, `packages/firefox/` | `node --test implementation/browser-extension/test/extension.test.js` |

---

## 3. Legacy Assumptions Superseded by the Product Reset

1. **PET / Desktop Companion & Browser Extension UI:** Legacy v1 centered on a floating PET companion, multi-browser Native Messaging pairing (`C2-R1`), and Edge App Mode (`GovernanceLauncher.exe`). The reset platform treats Governance as a **Personal AI Operations Platform**, with Browser Extension scoped to future notification/wakeup only.
2. **Pre-Reset Task & Doc Structure:** Legacy `docs/` and `reports/agentloop/` assumed incremental P2-4.x Desktop Companion phases. Those documents are now archived under `docs/archive/legacy-v1/` and `reports/archive/legacy-v1/`.
