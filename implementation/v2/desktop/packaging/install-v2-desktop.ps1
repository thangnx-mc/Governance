param(
    [ValidateSet("Install", "Finalize", "Rollback")]
    [string]$Action = "Install",
    [switch]$SkipBuild,
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Governance\v2\app"),
    [string]$DesktopShortcutDir = ([Environment]::GetFolderPath("Desktop")),
    [string]$StartMenuShortcutDir = (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Governance"),
    [switch]$NoShortcut,
    [switch]$SmokeVerified,
    [switch]$SimulatePostSwapFailure,
    [switch]$SimulateShortcutFailure
)

$ErrorActionPreference = "Stop"

$PendingManifest = "$InstallDir.pending-backup.json"

function Assert-NoRunningDesktop([string]$TargetDir) {
    $normTarget = [System.IO.Path]::GetFullPath($TargetDir)
    $running = Get-Process -Name "GovernanceV2Desktop" -ErrorAction SilentlyContinue | Where-Object {
        $_.Path -and ([System.IO.Path]::GetFullPath($_.Path) -like "$normTarget*")
    }
    if ($running) {
        throw "GovernanceV2Desktop.exe is currently running under $TargetDir. Close it before continuing."
    }
}

if ($Action -eq "Finalize") {
    if (-not $SmokeVerified) {
        throw "Finalize refused: -SmokeVerified is required after post-install launch and CUA smoke verification."
    }
    if (-not (Test-Path $PendingManifest)) {
        throw "No pending backup manifest found at $PendingManifest"
    }
    $manifest = Get-Content -Raw -Path $PendingManifest | ConvertFrom-Json
    if (-not (Test-Path $InstallDir)) {
        throw "Installed directory $InstallDir is missing; cannot finalize."
    }
    if ($manifest.backupDir -and (Test-Path $manifest.backupDir)) {
        Remove-Item -Recurse -Force $manifest.backupDir
        Write-Output "BACKUP_CLEANED=True"
    } else {
        Write-Output "BACKUP_CLEANED=False"
    }
    Remove-Item -Force $PendingManifest
    Write-Output "BACKUP_FINALIZED=True"
    Write-Output "INSTALL_DIR=$InstallDir"
    exit 0
}

if ($Action -eq "Rollback") {
    if (-not (Test-Path $PendingManifest)) {
        throw "No pending backup manifest found for rollback at $PendingManifest"
    }
    $manifest = Get-Content -Raw -Path $PendingManifest | ConvertFrom-Json
    Assert-NoRunningDesktop $InstallDir
    if (-not $manifest.backupDir -or -not (Test-Path $manifest.backupDir)) {
        throw "Retained backup directory missing: $($manifest.backupDir)"
    }
    if (Test-Path $InstallDir) {
        Remove-Item -Recurse -Force $InstallDir
    }
    Move-Item -Path $manifest.backupDir -Destination $InstallDir
    Remove-Item -Force $PendingManifest
    Write-Output "ROLLBACK_RESTORED=True"
    Write-Output "INSTALL_DIR=$InstallDir"
    exit 0
}

# Action -eq "Install"
if (Test-Path $PendingManifest) {
    throw "Pending backup manifest already exists at $PendingManifest. Run -Action Finalize -SmokeVerified or -Action Rollback first."
}

$RepoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\..\..\.."))
$SlnPath = Join-Path $RepoRoot "implementation\v2\desktop\Governance.V2.Desktop.sln"
$ReleaseBinDir = Join-Path $RepoRoot "implementation\v2\desktop\src\Governance.V2.Desktop\bin\Release\net10.0-windows"
$BridgeSrc = Join-Path $RepoRoot "implementation\v2\desktop\bridge\core-desktop-bridge.js"
$CoreSrcDir = Join-Path $RepoRoot "implementation\v2\core\src"
$McpSrcDir = Join-Path $RepoRoot "implementation\v2\mcp\src"

if (-not $SkipBuild) {
    Write-Output "Building Governance.V2.Desktop.sln (Release)..."
    dotnet build $SlnPath -c Release
    if ($LASTEXITCODE -ne 0) {
        throw "dotnet build failed with exit code $LASTEXITCODE"
    }
}

$BuildExe = Join-Path $ReleaseBinDir "GovernanceV2Desktop.exe"
if (-not (Test-Path $BuildExe)) {
    throw "Release binary not found at $BuildExe"
}
if (-not (Test-Path $BridgeSrc)) {
    throw "Bridge source not found at $BridgeSrc"
}

$BuildExeHash = (Get-FileHash $BuildExe -Algorithm SHA256).Hash
$BuildBridgeHash = (Get-FileHash $BridgeSrc -Algorithm SHA256).Hash

Assert-NoRunningDesktop $InstallDir

$InstallParent = Split-Path -Parent $InstallDir
New-Item -ItemType Directory -Path $InstallParent -Force | Out-Null

# 1. Stage and verify SHA-256 hashes completely BEFORE touching any existing installation
$StageDir = "$InstallDir.staging"
if (Test-Path $StageDir) { Remove-Item -Recurse -Force $StageDir }
New-Item -ItemType Directory -Path $StageDir -Force | Out-Null

Copy-Item -Path (Join-Path $ReleaseBinDir "*") -Destination $StageDir -Recurse -Force

$BridgeDestDir = Join-Path $StageDir "implementation\v2\desktop\bridge"
$CoreDestDir = Join-Path $StageDir "implementation\v2\core\src"
$McpDestDir = Join-Path $StageDir "implementation\v2\mcp\src"
New-Item -ItemType Directory -Path $BridgeDestDir, $CoreDestDir, $McpDestDir -Force | Out-Null

Copy-Item -Path $BridgeSrc -Destination (Join-Path $BridgeDestDir "core-desktop-bridge.js") -Force
Copy-Item -Path (Join-Path $CoreSrcDir "*") -Destination $CoreDestDir -Recurse -Force
Copy-Item -Path (Join-Path $McpSrcDir "*") -Destination $McpDestDir -Recurse -Force

$StagedExe = Join-Path $StageDir "GovernanceV2Desktop.exe"
$StagedBridge = Join-Path $StageDir "implementation\v2\desktop\bridge\core-desktop-bridge.js"
if ((Get-FileHash $StagedExe -Algorithm SHA256).Hash -ne $BuildExeHash) {
    Remove-Item -Recurse -Force $StageDir -ErrorAction SilentlyContinue
    throw "Staged SHA256 mismatch on GovernanceV2Desktop.exe"
}
if ((Get-FileHash $StagedBridge -Algorithm SHA256).Hash -ne $BuildBridgeHash) {
    Remove-Item -Recurse -Force $StageDir -ErrorAction SilentlyContinue
    throw "Staged SHA256 mismatch on core-desktop-bridge.js"
}

# 2. Backup existing installation (if present), swap staged version in, verify hashes & shortcuts,
#    and RETAIN backup until explicit -Action Finalize -SmokeVerified is run after CUA smoke testing.
$BackupDir = $null
if (Test-Path $InstallDir) {
    $BackupDir = "$InstallDir.backup-$PID-$(Get-Date -Format 'yyyyMMddHHmmss')"
    Move-Item -Path $InstallDir -Destination $BackupDir
}

$InstalledExe = Join-Path $InstallDir "GovernanceV2Desktop.exe"
$InstalledBridge = Join-Path $InstallDir "implementation\v2\desktop\bridge\core-desktop-bridge.js"
$InstExeHash = ""
$InstBridgeHash = ""

try {
    Move-Item -Path $StageDir -Destination $InstallDir

    if ($SimulatePostSwapFailure) {
        throw "Simulated post-swap deployment verification failure."
    }

    $InstExeHash = (Get-FileHash $InstalledExe -Algorithm SHA256).Hash
    $InstBridgeHash = (Get-FileHash $InstalledBridge -Algorithm SHA256).Hash

    if ($BuildExeHash -ne $InstExeHash) {
        throw "SHA256 mismatch on GovernanceV2Desktop.exe ($BuildExeHash != $InstExeHash)"
    }
    if ($BuildBridgeHash -ne $InstBridgeHash) {
        throw "SHA256 mismatch on core-desktop-bridge.js ($BuildBridgeHash != $InstBridgeHash)"
    }

    if (-not $NoShortcut) {
        if ($SimulateShortcutFailure) {
            throw "Simulated shortcut creation failure."
        }
        New-Item -ItemType Directory -Path $DesktopShortcutDir -Force | Out-Null
        New-Item -ItemType Directory -Path $StartMenuShortcutDir -Force | Out-Null

        $WshShell = New-Object -ComObject WScript.Shell
        $DesktopShortcutPath = Join-Path $DesktopShortcutDir "Governance.lnk"
        $StartMenuShortcutPath = Join-Path $StartMenuShortcutDir "Governance.lnk"

        foreach ($scPath in @($DesktopShortcutPath, $StartMenuShortcutPath)) {
            $Shortcut = $WshShell.CreateShortcut($scPath)
            $Shortcut.TargetPath = $InstalledExe
            $Shortcut.WorkingDirectory = $InstallDir
            $Shortcut.Description = "Governance V2 Native Desktop Workspace"
            $Shortcut.Save()
            $verifiedTarget = $WshShell.CreateShortcut($scPath).TargetPath
            if ($verifiedTarget -ne $InstalledExe) {
                throw "Shortcut verification failed for $scPath (target=$verifiedTarget != $InstalledExe)"
            }
            Write-Output "SHORTCUT_PATH=$scPath"
        }

        $OldV2Shortcut = Join-Path $DesktopShortcutDir "Governance V2 (MVP).lnk"
        if (Test-Path $OldV2Shortcut) {
            $oldSc = $WshShell.CreateShortcut($OldV2Shortcut)
            if ($oldSc.TargetPath -eq $InstalledExe) {
                Remove-Item -Force $OldV2Shortcut
                Write-Output "REMOVED_REDUNDANT_SHORTCUT=$OldV2Shortcut"
            }
        }
    }
} catch {
    if (Test-Path $InstallDir) {
        Remove-Item -Recurse -Force $InstallDir -ErrorAction SilentlyContinue
    }
    if ($BackupDir -and (Test-Path $BackupDir)) {
        Move-Item -Path $BackupDir -Destination $InstallDir
        Write-Output "ROLLBACK_RESTORED=True"
    }
    if (Test-Path $StageDir) {
        Remove-Item -Recurse -Force $StageDir -ErrorAction SilentlyContinue
    }
    if (Test-Path $PendingManifest) {
        Remove-Item -Force $PendingManifest -ErrorAction SilentlyContinue
    }
    throw
}

if ($BackupDir -and (Test-Path $BackupDir)) {
    $manifestJson = @{
        installDir = $InstallDir
        backupDir = $BackupDir
        createdAtUtc = (Get-Date).ToUniversalTime().ToString("o")
        exeSha256 = $InstExeHash
        bridgeSha256 = $InstBridgeHash
    } | ConvertTo-Json
    [System.IO.File]::WriteAllText($PendingManifest, $manifestJson, [System.Text.UTF8Encoding]::new($false))
    Write-Output "BACKUP_RETAINED=True"
    Write-Output "BACKUP_DIR=$BackupDir"
    Write-Output "PENDING_MANIFEST=$PendingManifest"
} else {
    Write-Output "BACKUP_RETAINED=False"
}

Write-Output "INSTALL_DIR=$InstallDir"
Write-Output "INSTALLED_EXE=$InstalledExe"
Write-Output "EXE_SHA256=$InstExeHash"
Write-Output "BRIDGE_SHA256=$InstBridgeHash"
Write-Output "PARITY_VERIFIED=True"
