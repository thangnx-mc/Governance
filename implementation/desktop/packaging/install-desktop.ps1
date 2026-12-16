# Official installer / upgrader for Governance Desktop Application (GOV-P2-4.7-C2-R1-C6).
# Broker-safe per-file transactional deployment with explicit JSON transaction journal,
# idempotent rollback recovery, and deferred Broker update staging when Broker is running.
# Preserves %LOCALAPPDATA%\Governance\credentials\, Broker state, pairing records,
# unowned files, Edge/Opera GX HKCU Native Messaging, and legacy %LOCALAPPDATA%\Governance\App.
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Governance\Desktop'),
  [string]$DesktopDir = ([Environment]::GetFolderPath('Desktop')),
  [string]$StartMenuDir = (Join-Path ([Environment]::GetFolderPath('Programs')) 'Governance'),
  [bool]$CreateDesktopShortcut = $true,
  [bool]$CreateStartMenuShortcut = $true,
  [switch]$DryRun,
  [switch]$ApplyPendingBrokerOnly,
  [switch]$DeferPendingCleanup,
  [ValidateSet('', 'DuringBackup', 'MidPromote', 'DuringValidation', 'InterruptMidPromote', 'MissingCoreAfterPromote')]
  [string]$FaultInject = '',
  [ValidateSet('', 'TempWriteFail', 'BeforeReplace', 'ReplaceFail', 'AfterReplace', 'InterruptDuringUpdate')]
  [string]$JournalFaultInject = '',
  [switch]$SimulateBrokerRunning,
  [string]$RepoRootOverride = ''
)

$ErrorActionPreference = 'Stop'

$PkgDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DesktopRoot = Split-Path -Parent $PkgDir
$RepoRoot = if ($RepoRootOverride -and $RepoRootOverride.Trim()) {
  [System.IO.Path]::GetFullPath($RepoRootOverride.Trim())
} else {
  [System.IO.Path]::GetFullPath((Join-Path $DesktopRoot '..\..'))
}
$DistDir = Join-Path $RepoRoot 'implementation\desktop\packaging\dist'
$IcoSrc = Join-Path $RepoRoot 'implementation\owner-console\packaging\governance.ico'
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
$JournalPath = Join-Path $InstallDir '.install-transaction.json'
$BackupsRoot = Join-Path $InstallDir '.install-backups'
$PendingBrokerDir = Join-Path $InstallDir '.pending-updates\broker'
$PendingBrokerPayloadDir = Join-Path $PendingBrokerDir 'payload'
$PendingBrokerManifestPath = Join-Path $PendingBrokerDir 'pending-update.json'

function Get-FileSha256([string]$Path) {
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
}

function Write-JsonAtomic([string]$TargetPath, $Object, [switch]$EnableFaultInject) {
  $dir = Split-Path -Parent $TargetPath
  if (-not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
  }
  $uid = "$([System.Diagnostics.Process]::GetCurrentProcess().Id).$([Guid]::NewGuid().ToString('N'))"
  $tmp = "$TargetPath.tmp.$uid"
  $prevBak = "$TargetPath.prev.$uid"
  $json = $Object | ConvertTo-Json -Depth 10
  $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($json)
  $activeFault = if ($EnableFaultInject) { $JournalFaultInject } else { '' }

  try {
    $fs = [System.IO.FileStream]::new(
      $tmp,
      [System.IO.FileMode]::CreateNew,
      [System.IO.FileAccess]::Write,
      [System.IO.FileShare]::None,
      4096,
      [System.IO.FileOptions]::WriteThrough
    )
    try {
      if ($activeFault -eq 'TempWriteFail') {
        $half = [Math]::Max(1, [int]($bytes.Length / 2))
        $fs.Write($bytes, 0, $half)
        $fs.Flush($true)
        throw 'INJECTED_JOURNAL_TEMP_WRITE_FAIL'
      }
      $fs.Write($bytes, 0, $bytes.Length)
      $fs.Flush($true)
    } finally {
      $fs.Dispose()
    }

    if ($activeFault -eq 'BeforeReplace') {
      throw 'INJECTED_JOURNAL_BEFORE_REPLACE'
    }
    if ($activeFault -eq 'InterruptDuringUpdate') {
      [Environment]::Exit(98)
    }

    if (Test-Path -LiteralPath $TargetPath) {
      if ($activeFault -eq 'ReplaceFail') {
        throw 'INJECTED_JOURNAL_REPLACE_FAIL'
      }
      [System.IO.File]::Replace($tmp, $TargetPath, $prevBak, $true)
      if (Test-Path -LiteralPath $prevBak) {
        Remove-Item -LiteralPath $prevBak -Force -ErrorAction SilentlyContinue
      }
    } else {
      if ($activeFault -eq 'ReplaceFail') {
        throw 'INJECTED_JOURNAL_MOVE_FAIL'
      }
      [System.IO.File]::Move($tmp, $TargetPath)
    }

    if ($activeFault -eq 'AfterReplace') {
      throw 'INJECTED_JOURNAL_AFTER_REPLACE'
    }
  } finally {
    if (Test-Path -LiteralPath $tmp) {
      Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $prevBak) {
      Remove-Item -LiteralPath $prevBak -Force -ErrorAction SilentlyContinue
    }
  }
}

function Get-RelativePathNormalized([string]$BaseDir, [string]$FullPath) {
  $baseFull = [System.IO.Path]::GetFullPath($BaseDir).TrimEnd('\', '/') + '\'
  $targetFull = [System.IO.Path]::GetFullPath($FullPath)
  if ($targetFull.StartsWith($baseFull, [System.StringComparison]::OrdinalIgnoreCase)) {
    return $targetFull.Substring($baseFull.Length)
  }
  throw "Path '$targetFull' is outside base directory '$baseFull'."
}

function Test-PidAlive([int]$ProcessId) {
  if ($ProcessId -le 0) { return $false }
  try {
    $null = Get-Process -Id $ProcessId -ErrorAction Stop
    return $true
  } catch {
    return $false
  }
}

function Test-DirectoryFilesLocked([string]$DirPath) {
  if (-not (Test-Path -LiteralPath $DirPath)) { return $false }
  $files = Get-ChildItem -LiteralPath $DirPath -Recurse -File -ErrorAction SilentlyContinue
  foreach ($f in $files) {
    try {
      $fs = [System.IO.File]::Open($f.FullName, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
      $fs.Close()
    } catch {
      return $true
    }
  }
  return $false
}

function Test-BrokerActiveInInstallDir([string]$TargetInstallDir, [switch]$Simulated) {
  if ($Simulated) {
    return @{ active = $true; reason = 'SIMULATED_BROKER_RUNNING' }
  }
  $brokerDir = [System.IO.Path]::GetFullPath((Join-Path $TargetInstallDir 'implementation\broker'))
  $brokerLock = Join-Path $brokerDir 'state\.broker.lock'
  if (Test-Path -LiteralPath $brokerLock) {
    try {
      $lockObj = Get-Content -LiteralPath $brokerLock -Raw | ConvertFrom-Json
      if ($lockObj -and $lockObj.pid -and (Test-PidAlive ([int]$lockObj.pid))) {
        return @{ active = $true; reason = "LIVE_BROKER_LOCK_PID_$($lockObj.pid)"; pid = [int]$lockObj.pid }
      }
    } catch {}
  }

  $brokerDirNorm = $brokerDir.ToLowerInvariant()
  try {
    $procs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue
    foreach ($p in $procs) {
      $cmd = [string]$p.CommandLine
      if ($cmd -and $cmd.ToLowerInvariant().Contains($brokerDirNorm)) {
        return @{ active = $true; reason = "LIVE_BROKER_PROCESS_PID_$($p.ProcessId)"; pid = [int]$p.ProcessId }
      }
    }
  } catch {}

  if (Test-DirectoryFilesLocked $brokerDir) {
    return @{ active = $true; reason = 'OPEN_FILE_HANDLE_IN_BROKER_DIR' }
  }

  return @{ active = $false; reason = 'BROKER_NOT_RUNNING' }
}

function Invoke-TransactionRollback([string]$JournalFile) {
  if (-not (Test-Path -LiteralPath $JournalFile)) {
    return
  }
  $journal = Get-Content -LiteralPath $JournalFile -Raw | ConvertFrom-Json
  if (-not $journal -or $journal.status -eq 'COMMITTED') {
    return
  }

  $journal.status = 'ROLLING_BACK'
  Write-JsonAtomic $JournalFile $journal

  $entries = @($journal.entries)
  [Array]::Reverse($entries)
  foreach ($entry in $entries) {
    $targetPath = Join-Path $journal.installDir $entry.relPath
    if ($entry.existedBefore) {
      if ($entry.backupPath -and (Test-Path -LiteralPath $entry.backupPath)) {
        $targetParent = Split-Path -Parent $targetPath
        if (-not (Test-Path -LiteralPath $targetParent)) {
          New-Item -ItemType Directory -Force -Path $targetParent | Out-Null
        }
        Copy-Item -LiteralPath $entry.backupPath -Destination $targetPath -Force
        $restoredHash = Get-FileSha256 $targetPath
        if ($restoredHash -ne $entry.originalSha256) {
          throw "Rollback integrity failure for '$($entry.relPath)': expected $($entry.originalSha256), got $restoredHash."
        }
      }
    } else {
      if (Test-Path -LiteralPath $targetPath) {
        Remove-Item -LiteralPath $targetPath -Force
      }
    }
  }

  if ($journal.stageDir -and (Test-Path -LiteralPath $journal.stageDir)) {
    Remove-Item -LiteralPath $journal.stageDir -Recurse -Force -ErrorAction SilentlyContinue
  }
  if ($journal.backupDir -and (Test-Path -LiteralPath $journal.backupDir)) {
    Remove-Item -LiteralPath $journal.backupDir -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $JournalFile) {
    Remove-Item -LiteralPath $JournalFile -Force
  }
  $journalParent = Split-Path -Parent $JournalFile
  if (Test-Path -LiteralPath $journalParent) {
    $jName = Split-Path -Leaf $JournalFile
    Get-ChildItem -LiteralPath $journalParent -Filter "$jName.tmp.*" -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
    Get-ChildItem -LiteralPath $journalParent -Filter "$jName.prev.*" -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
  }
}

function Copy-FilteredTree([string]$SourceDir, [string]$DestDir) {
  if (-not (Test-Path -LiteralPath $SourceDir)) {
    throw "Source directory missing: $SourceDir"
  }
  New-Item -ItemType Directory -Force -Path $DestDir | Out-Null
  $items = Get-ChildItem -LiteralPath $SourceDir -Force
  foreach ($item in $items) {
    if ($item.PSIsContainer) {
      if ($item.Name -ieq 'state') { continue }
      Copy-FilteredTree $item.FullName (Join-Path $DestDir $item.Name)
    } else {
      $name = $item.Name
      if ($name -like '*.log' -or $name -like '*.dpapi.json' -or $name -like '.broker.lock*') {
        continue
      }
      Copy-Item -LiteralPath $item.FullName -Destination (Join-Path $DestDir $name) -Force
    }
  }
}

# 0. Recover any prior incomplete transaction before doing anything else.
if (Test-Path -LiteralPath $JournalPath) {
  Write-Output "[installer] Incomplete transaction journal detected at $JournalPath; recovering..."
  Invoke-TransactionRollback $JournalPath
  Write-Output "[installer] Previous incomplete transaction rolled back cleanly."
}

$RequiredInstalledManifest = @(
  'GovernanceHost.exe',
  'GovernanceHost.dll',
  'GovernanceHost.runtimeconfig.json',
  'GovernanceHost.deps.json',
  'GovernanceConsole.exe',
  'GovernanceConsole.dll',
  'GovernanceConsole.runtimeconfig.json',
  'GovernanceConsole.deps.json',
  'Governance.Client.dll',
  'governance.ico',
  'install-metadata.json',
  'implementation\owner-console\src\server.js',
  'implementation\owner-console\src\auth.js',
  'implementation\owner-console\src\broker-supervisor.js',
  'implementation\owner-console\src\broker-client.js',
  'implementation\owner-console\src\autostart-coordinator.js',
  'implementation\owner-console\src\bridge-probes.js',
  'implementation\owner-console\src\windows-inspect.js',
  'implementation\owner-console\src\sanitize.js',
  'implementation\extension-host\src\dpapi.js',
  'implementation\extension-host\src\browser-pairing.js',
  'implementation\extension-host\src\host.js',
  'implementation\broker\src\broker.js',
  'implementation\broker\src\broker-mcp.js',
  'implementation\broker\src\store.js',
  'implementation\broker\src\webhook.js',
  'implementation\browser-extension\packages\chromium\manifest.json'
)

function Assert-InstalledLayoutComplete([string]$TargetDir) {
  $missing = @()
  foreach ($rel in $RequiredInstalledManifest) {
    $full = Join-Path $TargetDir $rel
    if (-not (Test-Path -LiteralPath $full)) {
      $missing += $rel
    }
  }
  if ($missing.Count -gt 0) {
    throw "Post-install layout validation failed: missing required Governance Core files under ${TargetDir}: $($missing -join ', ')"
  }
}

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
  (Join-Path $RepoRoot 'implementation\owner-console\src\auth.js'),
  (Join-Path $RepoRoot 'implementation\owner-console\src\broker-supervisor.js'),
  (Join-Path $RepoRoot 'implementation\owner-console\src\broker-client.js'),
  (Join-Path $RepoRoot 'implementation\owner-console\src\autostart-coordinator.js'),
  (Join-Path $RepoRoot 'implementation\owner-console\src\bridge-probes.js'),
  (Join-Path $RepoRoot 'implementation\owner-console\src\windows-inspect.js'),
  (Join-Path $RepoRoot 'implementation\owner-console\src\sanitize.js'),
  (Join-Path $RepoRoot 'implementation\extension-host\src\dpapi.js'),
  (Join-Path $RepoRoot 'implementation\extension-host\src\browser-pairing.js'),
  (Join-Path $RepoRoot 'implementation\extension-host\src\host.js'),
  (Join-Path $RepoRoot 'implementation\broker\src\broker.js'),
  (Join-Path $RepoRoot 'implementation\broker\src\broker-mcp.js'),
  (Join-Path $RepoRoot 'implementation\broker\src\store.js'),
  (Join-Path $RepoRoot 'implementation\broker\src\webhook.js'),
  (Join-Path $RepoRoot 'implementation\browser-extension\packages\chromium\manifest.json')
)

if (-not $ApplyPendingBrokerOnly) {
  foreach ($req in $RequiredSources) {
    if (-not (Test-Path -LiteralPath $req)) {
      throw "Missing required Desktop installation artifact: $req"
    }
  }
}

$BrokerState = Test-BrokerActiveInInstallDir $InstallDir -Simulated:$SimulateBrokerRunning

if ($DryRun) {
  Write-Output "[DRY-RUN] Verified Desktop artifacts from $RepoRoot"
  Write-Output "[DRY-RUN] InstallDir: $InstallDir (BrokerActive=$($BrokerState.active), Reason=$($BrokerState.reason))"
  if ($CreateDesktopShortcut) { Write-Output "[DRY-RUN] Would create Desktop shortcut in: $DesktopDir" }
  if ($CreateStartMenuShortcut) { Write-Output "[DRY-RUN] Would create Start Menu shortcut in: $StartMenuDir" }
  exit 0
}

if ($ApplyPendingBrokerOnly) {
  if ($BrokerState.active) {
    throw "Cannot apply pending Broker update while Broker is active ($($BrokerState.reason))."
  }
  if (-not (Test-Path -LiteralPath $PendingBrokerManifestPath)) {
    Write-Output "[installer] No pending Broker update found."
    exit 0
  }
  $pendingMeta = Get-Content -LiteralPath $PendingBrokerManifestPath -Raw | ConvertFrom-Json
  if (-not $pendingMeta -or -not $pendingMeta.files) {
    throw "Malformed pending Broker update manifest at $PendingBrokerManifestPath."
  }
  $stagedMap = @{}
  foreach ($prop in $pendingMeta.files.PSObject.Properties) {
    $rel = $prop.Name
    $expectedHash = [string]$prop.Value
    $stagedFile = Join-Path $PendingBrokerPayloadDir $rel
    if (-not (Test-Path -LiteralPath $stagedFile)) {
      throw "Pending Broker payload file missing: $stagedFile"
    }
    $actualHash = Get-FileSha256 $stagedFile
    if ($actualHash -ne $expectedHash) {
      throw "Pending Broker payload hash mismatch for '$rel': expected $expectedHash, got $actualHash."
    }
    $stagedMap[$rel] = @{ sourcePath = $stagedFile; expectedSha256 = $expectedHash }
  }

  $txId = "tx-$([System.Diagnostics.Process]::GetCurrentProcess().Id)-$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
  $BackupDir = Join-Path $BackupsRoot $txId
  New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null

  $entries = @()
  foreach ($rel in ($stagedMap.Keys | Sort-Object)) {
    $liveRel = "implementation\broker\$rel"
    $livePath = Join-Path $InstallDir $liveRel
    $existed = Test-Path -LiteralPath $livePath
    $origHash = if ($existed) { Get-FileSha256 $livePath } else { $null }
    $bakPath = if ($existed) { Join-Path $BackupDir $liveRel } else { $null }
    $entries += [ordered]@{
      relPath = $liveRel
      stagedPath = $stagedMap[$rel].sourcePath
      expectedSha256 = $stagedMap[$rel].expectedSha256
      existedBefore = $existed
      originalSha256 = $origHash
      backupPath = $bakPath
      promoted = $false
    }
  }

  $journal = [ordered]@{
    schemaVersion = 1
    txId = $txId
    status = 'BACKING_UP'
    installDir = $InstallDir
    stageDir = $null
    backupDir = $BackupDir
    entries = $entries
  }
  Write-JsonAtomic $JournalPath $journal

  try {
    foreach ($entry in $journal.entries) {
      if ($entry.existedBefore) {
        $bakParent = Split-Path -Parent $entry.backupPath
        if (-not (Test-Path -LiteralPath $bakParent)) { New-Item -ItemType Directory -Force -Path $bakParent | Out-Null }
        Copy-Item -LiteralPath (Join-Path $InstallDir $entry.relPath) -Destination $entry.backupPath -Force
      }
    }
    $journal.status = 'PROMOTING'
    Write-JsonAtomic $JournalPath $journal

    foreach ($entry in $journal.entries) {
      $dst = Join-Path $InstallDir $entry.relPath
      $dstParent = Split-Path -Parent $dst
      if (-not (Test-Path -LiteralPath $dstParent)) { New-Item -ItemType Directory -Force -Path $dstParent | Out-Null }
      Copy-Item -LiteralPath $entry.stagedPath -Destination $dst -Force
      $entry.promoted = $true
    }
    $journal.status = 'VALIDATING'
    Write-JsonAtomic $JournalPath $journal

    foreach ($entry in $journal.entries) {
      $dst = Join-Path $InstallDir $entry.relPath
      $actual = Get-FileSha256 $dst
      if ($actual -ne $entry.expectedSha256) {
        throw "Post-install validation hash mismatch for '$($entry.relPath)'."
      }
    }

    $journal.status = 'COMMITTED'
    Write-JsonAtomic $JournalPath $journal
    if ($DeferPendingCleanup) {
      $pendingMeta | Add-Member -NotePropertyName 'status' -NotePropertyValue 'APPLIED_PENDING_HEALTH' -Force
      $pendingMeta | Add-Member -NotePropertyName 'backupDir' -NotePropertyValue $BackupDir -Force
      $pendingMeta | Add-Member -NotePropertyName 'appliedAt' -NotePropertyValue ((Get-Date).ToUniversalTime().ToString('o')) -Force
      Write-JsonAtomic $PendingBrokerManifestPath $pendingMeta
      Remove-Item -LiteralPath $JournalPath -Force -ErrorAction SilentlyContinue
      Write-Output "[installer] Applied pending Broker update ($($journal.entries.Count) files); cleanup deferred until Broker health passes."
    } else {
      Remove-Item -LiteralPath $PendingBrokerDir -Recurse -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath $BackupDir -Recurse -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath $JournalPath -Force -ErrorAction SilentlyContinue
      Write-Output "[installer] Applied pending Broker update ($($journal.entries.Count) files)."
    }
    exit 0
  } catch {
    Invoke-TransactionRollback $JournalPath
    throw
  }
}

# 1. Build complete staging tree before modifying any live file.
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$txId = "tx-$([System.Diagnostics.Process]::GetCurrentProcess().Id)-$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
$StageDir = "$InstallDir.staging-$([System.Diagnostics.Process]::GetCurrentProcess().Id)-$txId"
$BrokerStageDir = "$InstallDir.broker-staging-$([System.Diagnostics.Process]::GetCurrentProcess().Id)-$txId"
$BackupDir = Join-Path $BackupsRoot $txId

if (Test-Path -LiteralPath $StageDir) { Remove-Item -Recurse -Force -LiteralPath $StageDir }
if (Test-Path -LiteralPath $BrokerStageDir) { Remove-Item -Recurse -Force -LiteralPath $BrokerStageDir }
New-Item -ItemType Directory -Force -Path $StageDir | Out-Null
New-Item -ItemType Directory -Force -Path $BrokerStageDir | Out-Null

try {
  Copy-Item -Path (Join-Path $DistDir '*') -Destination $StageDir -Recurse -Force
  Copy-Item -LiteralPath $IcoSrc -Destination (Join-Path $StageDir 'governance.ico') -Force

  foreach ($rel in @('implementation\owner-console', 'implementation\extension-host', 'implementation\browser-extension')) {
    Copy-FilteredTree (Join-Path $RepoRoot $rel) (Join-Path $StageDir $rel)
  }

  Copy-FilteredTree (Join-Path $RepoRoot 'implementation\broker') $BrokerStageDir

  $InstallMetadata = [ordered]@{
    sourceRepoRoot = $RepoRoot
    installedAt = (Get-Date).ToUniversalTime().ToString('o')
    installerModel = 'transactional-v1'
  }
  Write-JsonAtomic (Join-Path $StageDir 'install-metadata.json') $InstallMetadata

  # Compute expected SHA256 hashes for all staged Desktop files (and Broker files if Broker is inactive).
  $promotionTargets = @()
  foreach ($f in (Get-ChildItem -LiteralPath $StageDir -Recurse -File)) {
    $relPath = Get-RelativePathNormalized $StageDir $f.FullName
    $promotionTargets += @{
      relPath = $relPath
      stagedPath = $f.FullName
      expectedSha256 = Get-FileSha256 $f.FullName
    }
  }

  $brokerFiles = @()
  $brokerFileMap = [ordered]@{}
  foreach ($bf in (Get-ChildItem -LiteralPath $BrokerStageDir -Recurse -File)) {
    $bRel = Get-RelativePathNormalized $BrokerStageDir $bf.FullName
    $bHash = Get-FileSha256 $bf.FullName
    $brokerFileMap[$bRel] = $bHash
    $brokerFiles += @{
      relFromBroker = $bRel
      relPath = "implementation\broker\$bRel"
      stagedPath = $bf.FullName
      expectedSha256 = $bHash
    }
  }

  if (-not $BrokerState.active) {
    foreach ($bf in $brokerFiles) {
      $promotionTargets += @{
        relPath = $bf.relPath
        stagedPath = $bf.stagedPath
        expectedSha256 = $bf.expectedSha256
      }
    }
  } else {
    # Broker is active: never overwrite existing live Broker files, but safely seed any
    # completely missing Broker files so GovernanceHost Core-file validation cannot fail.
    foreach ($bf in $brokerFiles) {
      $liveBrokerFile = Join-Path $InstallDir $bf.relPath
      if (-not (Test-Path -LiteralPath $liveBrokerFile)) {
        $promotionTargets += @{
          relPath = $bf.relPath
          stagedPath = $bf.stagedPath
          expectedSha256 = $bf.expectedSha256
        }
      }
    }
  }

  # 2. Build explicit transaction journal BEFORE touching live installation.
  New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
  $entries = @()
  foreach ($item in ($promotionTargets | Sort-Object { $_.relPath })) {
    $livePath = Join-Path $InstallDir $item.relPath
    $existed = Test-Path -LiteralPath $livePath
    $origHash = if ($existed) { Get-FileSha256 $livePath } else { $null }
    $bakPath = if ($existed) { Join-Path $BackupDir $item.relPath } else { $null }
    $entries += [ordered]@{
      relPath = $item.relPath
      stagedPath = $item.stagedPath
      expectedSha256 = $item.expectedSha256
      existedBefore = $existed
      originalSha256 = $origHash
      backupPath = $bakPath
      promoted = $false
    }
  }

  $journal = [ordered]@{
    schemaVersion = 1
    txId = $txId
    status = 'BACKING_UP'
    installDir = $InstallDir
    stageDir = $StageDir
    backupDir = $BackupDir
    entries = $entries
  }
  Write-JsonAtomic $JournalPath $journal

  # 3. Backup existing target files.
  $bkCount = 0
  foreach ($entry in $journal.entries) {
    if ($entry.existedBefore) {
      $bakParent = Split-Path -Parent $entry.backupPath
      if (-not (Test-Path -LiteralPath $bakParent)) {
        New-Item -ItemType Directory -Force -Path $bakParent | Out-Null
      }
      Copy-Item -LiteralPath (Join-Path $InstallDir $entry.relPath) -Destination $entry.backupPath -Force
      $bkCount += 1
      if ($FaultInject -eq 'DuringBackup' -and $bkCount -ge 1) {
        throw 'INJECTED_FAULT_DURING_BACKUP'
      }
    }
  }

  # 4. Promote staged files per-file into $InstallDir.
  $journal.status = 'PROMOTING'
  Write-JsonAtomic $JournalPath $journal -EnableFaultInject

  $promCount = 0
  foreach ($entry in $journal.entries) {
    $dst = Join-Path $InstallDir $entry.relPath
    $dstParent = Split-Path -Parent $dst
    if (-not (Test-Path -LiteralPath $dstParent)) {
      New-Item -ItemType Directory -Force -Path $dstParent | Out-Null
    }
    Copy-Item -LiteralPath $entry.stagedPath -Destination $dst -Force
    $entry.promoted = $true
    $promCount += 1
    if ($FaultInject -eq 'MidPromote' -and $promCount -ge 2) {
      Write-JsonAtomic $JournalPath $journal
      throw 'INJECTED_FAULT_MID_PROMOTE'
    }
    if ($FaultInject -eq 'InterruptMidPromote' -and $promCount -ge 2) {
      Write-JsonAtomic $JournalPath $journal
      [Environment]::Exit(99)
    }
  }

  # 5. Post-deployment SHA256 validation & complete manifest layout verification.
  $journal.status = 'VALIDATING'
  Write-JsonAtomic $JournalPath $journal

  if ($FaultInject -eq 'DuringValidation') {
    throw 'INJECTED_FAULT_DURING_VALIDATION'
  }
  if ($FaultInject -eq 'MissingCoreAfterPromote') {
    $victim = Join-Path $InstallDir 'implementation\extension-host\src\dpapi.js'
    if (Test-Path -LiteralPath $victim) {
      Remove-Item -LiteralPath $victim -Force
    }
  }

  Assert-InstalledLayoutComplete -TargetDir $InstallDir

  foreach ($entry in $journal.entries) {
    $dst = Join-Path $InstallDir $entry.relPath
    if (-not (Test-Path -LiteralPath $dst)) {
      throw "Post-install validation failed: missing '$($entry.relPath)'."
    }
    $actual = Get-FileSha256 $dst
    if ($actual -ne $entry.expectedSha256) {
      throw "Post-install validation failed: hash mismatch for '$($entry.relPath)' (expected $($entry.expectedSha256), got $actual)."
    }
  }

  # 6. Handle Broker deferred staging or clear stale pending Broker update.
  if ($BrokerState.active) {
    if (Test-Path -LiteralPath $PendingBrokerPayloadDir) {
      Remove-Item -LiteralPath $PendingBrokerPayloadDir -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $PendingBrokerPayloadDir | Out-Null
    foreach ($bf in $brokerFiles) {
      $pDst = Join-Path $PendingBrokerPayloadDir $bf.relFromBroker
      $pParent = Split-Path -Parent $pDst
      if (-not (Test-Path -LiteralPath $pParent)) { New-Item -ItemType Directory -Force -Path $pParent | Out-Null }
      Copy-Item -LiteralPath $bf.stagedPath -Destination $pDst -Force
    }
    $pendingManifest = [ordered]@{
      schemaVersion = 1
      status = 'PENDING_BROKER_EXIT'
      createdAt = (Get-Date).ToUniversalTime().ToString('o')
      sourceRepoRoot = $RepoRoot
      targetDir = (Join-Path $InstallDir 'implementation\broker')
      brokerReason = $BrokerState.reason
      files = $brokerFileMap
    }
    Write-JsonAtomic $PendingBrokerManifestPath $pendingManifest
    foreach ($bKey in $brokerFileMap.Keys) {
      $pFile = Join-Path $PendingBrokerPayloadDir $bKey
      if (-not (Test-Path -LiteralPath $pFile) -or ((Get-FileSha256 $pFile) -ne [string]$brokerFileMap[$bKey])) {
        throw "Pending Broker payload validation failed for '$bKey'."
      }
    }
    Write-Output "[installer] Broker is active ($($BrokerState.reason)); staged deferred Broker update at $PendingBrokerManifestPath."
  } else {
    if (Test-Path -LiteralPath $PendingBrokerDir) {
      Remove-Item -LiteralPath $PendingBrokerDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  # 7. Commit transaction and clean up temporary staging/backup/journal ONLY after validation.
  $journal.status = 'COMMITTED'
  Write-JsonAtomic $JournalPath $journal
  Remove-Item -LiteralPath $BackupDir -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $JournalPath -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $StageDir -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $BrokerStageDir -Recurse -Force -ErrorAction SilentlyContinue
} catch {
  Invoke-TransactionRollback $JournalPath
  if (Test-Path -LiteralPath $StageDir) { Remove-Item -LiteralPath $StageDir -Recurse -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $BrokerStageDir) { Remove-Item -LiteralPath $BrokerStageDir -Recurse -Force -ErrorAction SilentlyContinue }
  throw
}

$TargetExe = Join-Path $InstallDir 'GovernanceHost.exe'
$TargetIco = Join-Path $InstallDir 'governance.ico'
if ($CreateDesktopShortcut -or $CreateStartMenuShortcut) {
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
}

Write-Output "Installed Governance Desktop to $InstallDir"
