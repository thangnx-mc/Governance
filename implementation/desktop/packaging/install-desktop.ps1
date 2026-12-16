# Official installer / upgrader for Governance Desktop Application (GOV-P2-4.7 Phase 3).
# Installs GovernanceHost.exe, GovernanceConsole.exe, Governance.Client.dll, and Governance Core
# into %LOCALAPPDATA%\Governance\Desktop.
# Preserves %LOCALAPPDATA%\Governance\credentials\, Broker state, Edge HKCU Native Messaging,
# Edge profile, and legacy %LOCALAPPDATA%\Governance\App (temporary rollback).
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Governance\Desktop'),
  [string]$DesktopDir = ([Environment]::GetFolderPath('Desktop')),
  [string]$StartMenuDir = (Join-Path ([Environment]::GetFolderPath('Programs')) 'Governance'),
  [bool]$CreateDesktopShortcut = $true,
  [bool]$CreateStartMenuShortcut = $true,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$PkgDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DesktopRoot = Split-Path -Parent $PkgDir
$RepoRoot = [System.IO.Path]::GetFullPath((Join-Path $DesktopRoot '..\..'))
$DistDir = Join-Path $PkgDir 'dist'
$IcoSrc = Join-Path $RepoRoot 'implementation\owner-console\packaging\governance.ico'

$RequiredSources = @(
  (Join-Path $DistDir 'GovernanceHost.exe'),
  (Join-Path $DistDir 'GovernanceHost.dll'),
  (Join-Path $DistDir 'GovernanceHost.runtimeconfig.json'),
  (Join-Path $DistDir 'GovernanceHost.deps.json'),
  (Join-Path $DistDir 'GovernanceConsole.exe'),
  (Join-Path $DistDir 'GovernanceConsole.dll'),
  (Join-Path $DistDir 'GovernanceConsole.runtimeconfig.json'),
  (Join-Path $DistDir 'GovernanceConsole.deps.json'),
  (Join-Path $DistDir 'Governance.Client.dll'),
  $IcoSrc,
  (Join-Path $RepoRoot 'implementation\owner-console\src\server.js'),
  (Join-Path $RepoRoot 'implementation\broker\src\broker.js'),
  (Join-Path $RepoRoot 'implementation\extension-host\src\dpapi.js')
)

foreach ($req in $RequiredSources) {
  if (-not (Test-Path -LiteralPath $req)) {
    throw "Missing required Desktop installation artifact: $req"
  }
}

if ($DryRun) {
  Write-Output "[DRY-RUN] Verified Desktop artifacts from $RepoRoot"
  Write-Output "[DRY-RUN] Would install/upgrade Governance Desktop to: $InstallDir"
  if ($CreateDesktopShortcut) { Write-Output "[DRY-RUN] Would create Desktop shortcut in: $DesktopDir" }
  if ($CreateStartMenuShortcut) { Write-Output "[DRY-RUN] Would create Start Menu shortcut in: $StartMenuDir" }
  exit 0
}

$ParentDir = Split-Path -Parent $InstallDir
New-Item -ItemType Directory -Force -Path $ParentDir | Out-Null

$StageDir = "$InstallDir.staging-$([System.Diagnostics.Process]::GetCurrentProcess().Id)"
$BackupDir = "$InstallDir.backup-$([System.Diagnostics.Process]::GetCurrentProcess().Id)"

if (Test-Path -LiteralPath $StageDir) { Remove-Item -Recurse -Force -LiteralPath $StageDir }
New-Item -ItemType Directory -Force -Path $StageDir | Out-Null

try {
  Copy-Item -Path (Join-Path $DistDir '*') -Destination $StageDir -Recurse -Force
  Copy-Item -LiteralPath $IcoSrc -Destination (Join-Path $StageDir 'governance.ico') -Force

  $SubDirs = @(
    'implementation\owner-console',
    'implementation\broker',
    'implementation\extension-host',
    'implementation\browser-extension'
  )
  foreach ($rel in $SubDirs) {
    $srcSub = Join-Path $RepoRoot $rel
    $dstSub = Join-Path $StageDir $rel
    New-Item -ItemType Directory -Force -Path $dstSub | Out-Null
    Copy-Item -Path (Join-Path $srcSub '*') -Destination $dstSub -Recurse -Force -Exclude @('state', '*.log', '*.dpapi.json', '.broker.lock*')
  }

  $InstallMetadata = [ordered]@{
    sourceRepoRoot = $RepoRoot
    installedAt = (Get-Date).ToUniversalTime().ToString('o')
  }
  $InstallMetadata | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $StageDir 'install-metadata.json') -Encoding UTF8

  if (Test-Path -LiteralPath $InstallDir) {
    if (Test-Path -LiteralPath $BackupDir) { Remove-Item -Recurse -Force -LiteralPath $BackupDir }
    Move-Item -LiteralPath $InstallDir -Destination $BackupDir
  }
  Move-Item -LiteralPath $StageDir -Destination $InstallDir
  if (Test-Path -LiteralPath $BackupDir) { Remove-Item -Recurse -Force -LiteralPath $BackupDir }
} catch {
  if ((-not (Test-Path -LiteralPath $InstallDir)) -and (Test-Path -LiteralPath $BackupDir)) {
    Move-Item -LiteralPath $BackupDir -Destination $InstallDir
  }
  if (Test-Path -LiteralPath $StageDir) { Remove-Item -Recurse -Force -LiteralPath $StageDir -ErrorAction SilentlyContinue }
  throw
}

$TargetExe = Join-Path $InstallDir 'GovernanceHost.exe'
$TargetIco = Join-Path $InstallDir 'governance.ico'
$WshShell = New-Object -ComObject WScript.Shell

function New-DesktopShortcut([string]$ShortcutPath) {
  $dir = Split-Path -Parent $ShortcutPath
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $sc = $WshShell.CreateShortcut($ShortcutPath)
  $sc.TargetPath = $TargetExe
  $sc.WorkingDirectory = $InstallDir
  $sc.IconLocation = "$TargetIco,0"
  $sc.Description = 'Launch Governance Desktop Application'
  $sc.Save()
}

if ($CreateDesktopShortcut) {
  New-DesktopShortcut (Join-Path $DesktopDir 'Governance.lnk')
}
if ($CreateStartMenuShortcut) {
  New-DesktopShortcut (Join-Path $StartMenuDir 'Governance.lnk')
}

Write-Output "Installed Governance Desktop to $InstallDir"
