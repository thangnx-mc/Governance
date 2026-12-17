# Governance V2 CUA Driver Prototype (`GOV-CUA-RESEARCH-01`)

Isolated Computer Use prototype wrapping `trycua/cua` (`cua-driver 0.76.7`, MIT License) for observing and testing `GovernanceV2Desktop.exe` (`.NET 10` WPF) without modifying Governance Core, `GOV-P1-5` Desktop source, or live Antigravity MCP config.

## Architecture

```
MCP Client (Test Runner / Future Executor)
  -> governance-cua-mcp-proxy.js (stdio JSON-RPC 2.0, process/window allowlist, audit log)
    -> cua-driver.exe mcp --direct (CUA_DRIVER_POLICY_FILE + CUA_DRIVER_RS_HOME)
      -> Windows UI Automation (UIA) / Win32 / WGC
        -> GovernanceV2Desktop.exe (--data-dir <isolated-temp-dir>)
```

## Runtime Binary Location (Not Committed to Git)

Downloaded and SHA-256 verified outside the repository:
- Binary: `%LOCALAPPDATA%\Governance\cua-prototype\bin\v0.76.7\cua-driver.exe`
- Home: `%LOCALAPPDATA%\Governance\cua-prototype\home`

## Tests & Experiment

```powershell
node --test implementation/v2/cua-prototype/test/cua-proxy.test.js
node implementation/v2/cua-prototype/scripts/run-gui-experiment.mjs
```
