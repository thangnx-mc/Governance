# Owner-authorized installer / upgrader for Governance Owner Console (GOV-P2-3.4).
# Preserves %LOCALAPPDATA%\Governance\credentials\, Broker state, Edge Registry, and Edge profile.
# Never modifies global Windows execution policy, Windows Services, or startup auto-run.
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Governance\App'),
  [string]$DesktopDir = ([Environment]::GetFolderPath('Desktop')),
  [string]$StartMenuDir = (Join-Path ([Environment]::GetFolderPath('Programs')) 'Governance'),
  [bool]$CreateDesktopShortcut = $true,
  [bool]$CreateStartMenuShortcut = $true,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$PkgDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = [System.IO.Path]::GetFullPath((Join-Path $PkgDir '..\..\..'))
$ExeSrc = Join-Path $PkgDir 'dist\GovernanceLauncher.exe'
$IcoSrc = Join-Path $PkgDir 'governance.ico'

$RequiredSources = @(
  $ExeSrc,
  $IcoSrc,
  (Join-Path $RepoRoot 'implementation\owner-console\app-manifest.json'),
  (Join-Path $RepoRoot 'implementation\owner-console\bin\launch-owner-console.js'),
  (Join-Path $RepoRoot 'implementation\owner-console\src\server.js'),
  (Join-Path $RepoRoot 'implementation\broker\src\broker.js'),
  (Join-Path $RepoRoot 'implementation\extension-host\src\dpapi.js')
)

foreach ($req in $RequiredSources) {
  if (-not (Test-Path -LiteralPath $req)) {
    throw "Missing required installation artifact: $req"
  }
}

if ($DryRun) {
  Write-Output "[DRY-RUN] Verified source artifacts from $RepoRoot"
  Write-Output "[DRY-RUN] Would install/upgrade to: $InstallDir"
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
  Copy-Item -LiteralPath $ExeSrc -Destination (Join-Path $StageDir 'GovernanceLauncher.exe') -Force
  Copy-Item -LiteralPath $IcoSrc -Destination (Join-Path $StageDir 'governance.ico') -Force

  $SubDirs = @(
    'implementation\owner-console',
    'implementation\broker',
    'implementation\extension-host'
  )
  foreach ($rel in $SubDirs) {
    $srcSub = Join-Path $RepoRoot $rel
    $dstSub = Join-Path $StageDir $rel
    New-Item -ItemType Directory -Force -Path $dstSub | Out-Null
    Copy-Item -Path (Join-Path $srcSub '*') -Destination $dstSub -Recurse -Force -Exclude @('state', '*.log', '*.dpapi.json', '.broker.lock*')
  }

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

$TargetExe = Join-Path $InstallDir 'GovernanceLauncher.exe'
$TargetIco = Join-Path $InstallDir 'governance.ico'
$WshShell = New-Object -ComObject WScript.Shell

function New-GovernanceShortcut([string]$ShortcutPath) {
  $dir = Split-Path -Parent $ShortcutPath
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $sc = $WshShell.CreateShortcut($ShortcutPath)
  $sc.TargetPath = $TargetExe
  $sc.WorkingDirectory = $InstallDir
  $sc.IconLocation = "$TargetIco,0"
  $sc.Description = 'Launch Governance Owner Console'
  $sc.Save()
}

if ($CreateDesktopShortcut) {
  New-GovernanceShortcut (Join-Path $DesktopDir 'Governance.lnk')
}
if ($CreateStartMenuShortcut) {
  New-GovernanceShortcut (Join-Path $StartMenuDir 'Governance.lnk')
}

Write-Output "Installed Governance to $InstallDir"
