# Governance V2 Native Desktop Workspace MVP (`GOV-P1-5`)

Native Windows WPF (.NET 10 LTS) desktop workspace for Governance V2, launching directly without a mandatory login screen (`ADR-007`) and communicating with `GOV-P1-1` Core, `GOV-P1-2` Evidence Collector, and `GOV-P1-3` MCP Gateway over a private local stdio Core Bridge (`bridge/core-desktop-bridge.js`).

## Structure
- `bridge/core-desktop-bridge.js`: Private local JSON-RPC 2.0 stdio bridge (no listening HTTP port).
- `src/Governance.V2.CoreClient/`: Shared .NET 10 models, `ICoreBridgeClient`, `StdioCoreBridgeClient`, and `WorkspaceViewModel`.
- `src/Governance.V2.Desktop/`: Dark-first WPF application (`GovernanceV2Desktop.exe`) with 7 separate modules (`Dashboard`, `Projects`, `Documents`, `Tasks / Kanban`, `Local Evidence`, `MCP Status`, `Activity`).
- `tests/Governance.V2.Desktop.Tests/`: xUnit ViewModel + live stdio bridge integration tests.

## Build & Test
```powershell
dotnet build implementation/v2/desktop/Governance.V2.Desktop.sln -c Release
dotnet test implementation/v2/desktop/tests/Governance.V2.Desktop.Tests/Governance.V2.Desktop.Tests.csproj -c Release --no-build
node --test implementation/v2/desktop/test/desktop-bridge.test.js
```
