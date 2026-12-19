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
    [switch]$SimulateShortcutFailure,
    [switch]$SimulateManifestWriteFailure
)

$ErrorActionPreference = "Stop"

function Get-CanonicalPath([string]$RawPath, [string]$Label) {
    if ([string]::IsNullOrWhiteSpace($RawPath)) {
        throw "Invalid ${Label}: path is null or empty."
    }
    if ($RawPath.IndexOf([char]0) -ge 0) {
        throw "Invalid ${Label}: path contains NUL character."
    }
    if (-not [System.IO.Path]::IsPathRooted($RawPath)) {
        throw "Invalid ${Label}: path must be rooted ($RawPath)."
    }
    $segments = $RawPath -split '[\\/]'
    if ($segments -contains '..') {
        throw "Invalid ${Label}: traversal segment '..' is not permitted ($RawPath)."
    }
    $full = [System.IO.Path]::GetFullPath($RawPath)
    if ($full.Length -gt 3) {
        $full = $full.TrimEnd('\', '/')
    }
    return $full
}

function Assert-NotReparsePoint([string]$PathToCheck, [string]$Label) {
    if (Test-Path -LiteralPath $PathToCheck) {
        $item = Get-Item -LiteralPath $PathToCheck -Force
        if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "Refused ${Label}: reparse point / junction / symlink is not permitted ($PathToCheck)."
        }
    }
}

function Resolve-ValidatedPendingManifest([string]$ManifestPath, [string]$RequestedInstallDir, [bool]$VerifyInstalledHashes) {
    $canonRequestedInstallDir = Get-CanonicalPath $RequestedInstallDir "requested installDir"
    $expectedParent = Split-Path -Parent $canonRequestedInstallDir
    $installLeaf = Split-Path -Leaf $canonRequestedInstallDir

    if (-not (Test-Path -LiteralPath $expectedParent -PathType Container)) {
        throw "Refused: install parent directory does not exist ($expectedParent)."
    }
    Assert-NotReparsePoint $expectedParent "installParent"

    if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
        throw "No pending backup manifest found at $ManifestPath"
    }
    Assert-NotReparsePoint $ManifestPath "pendingManifest"

    $rawJson = Get-Content -Raw -LiteralPath $ManifestPath
    if ([string]::IsNullOrWhiteSpace($rawJson)) {
        throw "Malformed pending backup manifest: file is empty ($ManifestPath)."
    }
    try {
        $manifest = $rawJson | ConvertFrom-Json
    } catch {
        throw "Malformed pending backup manifest JSON at ${ManifestPath}: $($_.Exception.Message)"
    }
    if ($null -eq $manifest) {
        throw "Malformed pending backup manifest: parsed null ($ManifestPath)."
    }

    foreach ($field in @("installDir", "backupDir", "createdAtUtc", "exeSha256", "bridgeSha256")) {
        $prop = $manifest.PSObject.Properties[$field]
        if ($null -eq $prop -or -not ($prop.Value -is [string]) -or [string]::IsNullOrWhiteSpace($prop.Value)) {
            throw "Invalid pending backup manifest: missing or non-string required field '$field'."
        }
    }

    [DateTimeOffset]$parsedDate = [DateTimeOffset]::MinValue
    if (-not [DateTimeOffset]::TryParse($manifest.createdAtUtc, [ref]$parsedDate)) {
        throw "Invalid pending backup manifest: createdAtUtc is not a valid timestamp ($($manifest.createdAtUtc))."
    }
    if ($manifest.exeSha256 -notmatch '^[0-9A-Fa-f]{64}$') {
        throw "Invalid pending backup manifest: exeSha256 is not a valid 64-hex SHA-256."
    }
    if ($manifest.bridgeSha256 -notmatch '^[0-9A-Fa-f]{64}$') {
        throw "Invalid pending backup manifest: bridgeSha256 is not a valid 64-hex SHA-256."
    }

    $canonManifestInstallDir = Get-CanonicalPath $manifest.installDir "manifest.installDir"
    if (-not [string]::Equals($canonManifestInstallDir, $canonRequestedInstallDir, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Refused: manifest installDir ($canonManifestInstallDir) does not match requested installDir ($canonRequestedInstallDir)."
    }

    $canonBackupDir = Get-CanonicalPath $manifest.backupDir "manifest.backupDir"
    $backupParent = Split-Path -Parent $canonBackupDir
    $backupLeaf = Split-Path -Leaf $canonBackupDir
    if (-not [string]::Equals($backupParent, $expectedParent, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Refused: backupDir ($canonBackupDir) is outside expected install parent ($expectedParent)."
    }
    if ([string]::Equals($canonBackupDir, $canonRequestedInstallDir, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Refused: backupDir cannot equal installDir ($canonBackupDir)."
    }
    $backupPattern = "^$([regex]::Escape($installLeaf))\.backup-\d+-\d{14}$"
    if ($backupLeaf -notmatch $backupPattern) {
        throw "Refused: backupDir name ($backupLeaf) does not match expected backup naming convention ($backupPattern)."
    }
    if (-not (Test-Path -LiteralPath $canonBackupDir -PathType Container)) {
        throw "Refused: backupDir does not exist or is not a directory ($canonBackupDir)."
    }
    Assert-NotReparsePoint $canonBackupDir "backupDir"

    if ($VerifyInstalledHashes) {
        if (-not (Test-Path -LiteralPath $canonRequestedInstallDir -PathType Container)) {
            throw "Installed directory $canonRequestedInstallDir is missing; cannot verify integrity."
        }
        Assert-NotReparsePoint $canonRequestedInstallDir "installDir"

        foreach ($relDir in @("implementation", "implementation\v2", "implementation\v2\desktop", "implementation\v2\desktop\bridge")) {
            $subDir = Join-Path $canonRequestedInstallDir $relDir
            if (-not (Test-Path -LiteralPath $subDir -PathType Container)) {
                throw "Installed layout directory missing: $subDir"
            }
            Assert-NotReparsePoint $subDir $relDir
        }

        $installedExe = Join-Path $canonRequestedInstallDir "GovernanceV2Desktop.exe"
        $installedBridge = Join-Path $canonRequestedInstallDir "implementation\v2\desktop\bridge\core-desktop-bridge.js"
        if (-not (Test-Path -LiteralPath $installedExe -PathType Leaf)) {
            throw "Installed executable missing: $installedExe"
        }
        Assert-NotReparsePoint $installedExe "GovernanceV2Desktop.exe"
        if (-not (Test-Path -LiteralPath $installedBridge -PathType Leaf)) {
            throw "Installed bridge missing: $installedBridge"
        }
        Assert-NotReparsePoint $installedBridge "core-desktop-bridge.js"

        $actualExeHash = (Get-FileHash -LiteralPath $installedExe -Algorithm SHA256).Hash
        $actualBridgeHash = (Get-FileHash -LiteralPath $installedBridge -Algorithm SHA256).Hash
        if (-not [string]::Equals($actualExeHash, $manifest.exeSha256, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "Finalize refused: installed GovernanceV2Desktop.exe SHA-256 mismatch ($actualExeHash != $($manifest.exeSha256))."
        }
        if (-not [string]::Equals($actualBridgeHash, $manifest.bridgeSha256, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "Finalize refused: installed core-desktop-bridge.js SHA-256 mismatch ($actualBridgeHash != $($manifest.bridgeSha256))."
        }
    }

    return @{
        InstallDir = $canonRequestedInstallDir
        BackupDir = $canonBackupDir
        Manifest = $manifest
    }
}

$InstallDir = Get-CanonicalPath $InstallDir "InstallDir"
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
    $validated = Resolve-ValidatedPendingManifest -ManifestPath $PendingManifest -RequestedInstallDir $InstallDir -VerifyInstalledHashes $true
    Write-Output "MANIFEST_VERIFIED=True"
    Write-Output "HASHES_VERIFIED=True"

    Remove-Item -LiteralPath $validated.BackupDir -Recurse -Force
    Write-Output "BACKUP_CLEANED=True"
    Remove-Item -LiteralPath $PendingManifest -Force
    Write-Output "BACKUP_FINALIZED=True"
    Write-Output "INSTALL_DIR=$($validated.InstallDir)"
    exit 0
}

if ($Action -eq "Rollback") {
    $validated = Resolve-ValidatedPendingManifest -ManifestPath $PendingManifest -RequestedInstallDir $InstallDir -VerifyInstalledHashes $false
    Assert-NoRunningDesktop $validated.InstallDir
    if (Test-Path -LiteralPath $validated.InstallDir) {
        Assert-NotReparsePoint $validated.InstallDir "installDir"
        Remove-Item -LiteralPath $validated.InstallDir -Recurse -Force
    }
    Move-Item -LiteralPath $validated.BackupDir -Destination $validated.InstallDir
    Remove-Item -LiteralPath $PendingManifest -Force
    Write-Output "ROLLBACK_RESTORED=True"
    Write-Output "INSTALL_DIR=$($validated.InstallDir)"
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

    if ($BackupDir -and (Test-Path -LiteralPath $BackupDir)) {
        if ($SimulateManifestWriteFailure) {
            throw "Simulated pending manifest write failure."
        }
        $manifestJson = @{
            installDir = $InstallDir
            backupDir = $BackupDir
            createdAtUtc = (Get-Date).ToUniversalTime().ToString("o")
            exeSha256 = $InstExeHash
            bridgeSha256 = $InstBridgeHash
        } | ConvertTo-Json
        $tmpManifest = "$PendingManifest.tmp-$PID"
        [System.IO.File]::WriteAllText($tmpManifest, $manifestJson, [System.Text.UTF8Encoding]::new($false))
        Move-Item -LiteralPath $tmpManifest -Destination $PendingManifest -Force
        Write-Output "BACKUP_RETAINED=True"
        Write-Output "BACKUP_DIR=$BackupDir"
        Write-Output "PENDING_MANIFEST=$PendingManifest"
    } else {
        Write-Output "BACKUP_RETAINED=False"
    }
} catch {
    $tmpManifest = "$PendingManifest.tmp-$PID"
    if (Test-Path -LiteralPath $tmpManifest) {
        Remove-Item -LiteralPath $tmpManifest -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $PendingManifest) {
        Remove-Item -LiteralPath $PendingManifest -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $InstallDir) {
        Remove-Item -LiteralPath $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($BackupDir -and (Test-Path -LiteralPath $BackupDir)) {
        try {
            Move-Item -LiteralPath $BackupDir -Destination $InstallDir
            Write-Output "ROLLBACK_RESTORED=True"
        } catch {
            Write-Output "ROLLBACK_RESTORED=False"
            Write-Output "BACKUP_PRESERVED=$BackupDir"
            throw "Automatic rollback failed after error ($($_.Exception.Message)). Previous installation backup is preserved at $BackupDir."
        }
    }
    if (Test-Path -LiteralPath $StageDir) {
        Remove-Item -LiteralPath $StageDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    throw
}

Write-Output "INSTALL_DIR=$InstallDir"
Write-Output "INSTALLED_EXE=$InstalledExe"
Write-Output "EXE_SHA256=$InstExeHash"
Write-Output "BRIDGE_SHA256=$InstBridgeHash"
Write-Output "PARITY_VERIFIED=True"
