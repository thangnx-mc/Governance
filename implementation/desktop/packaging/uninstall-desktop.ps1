# Safe uninstaller for Governance Desktop Application (GOV-P2-4.7 Phase 3).
# Preserves %LOCALAPPDATA%\Governance\credentials\, Broker state, Edge HKCU Native Messaging,
# and legacy %LOCALAPPDATA%\Governance\App rollback directory.
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Governance\Desktop'),
  [string]$DesktopDir = ([Environment]::GetFolderPath('Desktop')),
  [string]$StartMenuDir = (Join-Path ([Environment]::GetFolderPath('Programs')) 'Governance')
)

$ErrorActionPreference = 'Stop'

$ExpectedExe = Join-Path $InstallDir 'GovernanceHost.exe'
$WshShell = New-Object -ComObject WScript.Shell

function Remove-MatchingShortcut([string]$LinkPath) {
  if (-not (Test-Path -LiteralPath $LinkPath)) { return }
  $sc = $WshShell.CreateShortcut($LinkPath)
  if ([string]::Equals($sc.TargetPath, $ExpectedExe, [System.StringComparison]::OrdinalIgnoreCase)) {
    Remove-Item -LiteralPath $LinkPath -Force
  }
}

Remove-MatchingShortcut (Join-Path $DesktopDir 'Governance.lnk')
Remove-MatchingShortcut (Join-Path $StartMenuDir 'Governance.lnk')

if (Test-Path -LiteralPath $StartMenuDir) {
  $remaining = @(Get-ChildItem -LiteralPath $StartMenuDir -ErrorAction SilentlyContinue)
  if ($remaining.Count -eq 0) { Remove-Item -LiteralPath $StartMenuDir -Force }
}

if (Test-Path -LiteralPath $InstallDir) {
  Remove-Item -Recurse -Force -LiteralPath $InstallDir
}

Write-Output "Uninstalled Governance Desktop from $InstallDir (DPAPI credentials, Broker state, and Edge registration preserved)."
