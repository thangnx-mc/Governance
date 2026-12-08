# Safe uninstaller for Governance Owner Console (GOV-P2-3.4).
# Preserves %LOCALAPPDATA%\Governance\credentials\ and Broker state by default.
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Governance\App'),
  [string]$DesktopDir = ([Environment]::GetFolderPath('Desktop')),
  [string]$StartMenuDir = (Join-Path ([Environment]::GetFolderPath('Programs')) 'Governance')
)

$ErrorActionPreference = 'Stop'

$DesktopLink = Join-Path $DesktopDir 'Governance.lnk'
$StartMenuLink = Join-Path $StartMenuDir 'Governance.lnk'

if (Test-Path -LiteralPath $DesktopLink) { Remove-Item -LiteralPath $DesktopLink -Force }
if (Test-Path -LiteralPath $StartMenuLink) { Remove-Item -LiteralPath $StartMenuLink -Force }
if (Test-Path -LiteralPath $StartMenuDir) {
  $remaining = @(Get-ChildItem -LiteralPath $StartMenuDir -ErrorAction SilentlyContinue)
  if ($remaining.Count -eq 0) { Remove-Item -LiteralPath $StartMenuDir -Force }
}
if (Test-Path -LiteralPath $InstallDir) {
  Remove-Item -Recurse -Force -LiteralPath $InstallDir
}

Write-Output "Uninstalled Governance app from $InstallDir (DPAPI credentials and Broker state preserved)."
