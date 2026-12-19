param(
    [switch]$SkipBuild,
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Governance\v2\app"),
    [switch]$NoShortcut,
    [switch]$SimulatePostSwapFailure
)

$ErrorActionPreference = "Stop"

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

$running = Get-Process -Name "GovernanceV2Desktop" -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -and ([System.IO.Path]::GetFullPath($_.Path) -like "$InstallDir*")
}
if ($running) {
    throw "GovernanceV2Desktop.exe is currently running under $InstallDir. Close it before updating."
}

$InstallParent = Split-Path -Parent $InstallDir
New-Item -ItemType Directory -Path $InstallParent -Force | Out-Null

# 1. Prepare and verify staging directory completely BEFORE touching any existing installation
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

# 2. Backup existing installation (if present) and atomically swap + verify, with full rollback on error
$BackupDir = $null
if (Test-Path $InstallDir) {
    $BackupDir = "$InstallDir.backup-$PID-$(Get-Date -Format 'yyyyMMddHHmmss')"
    Move-Item -Path $InstallDir -Destination $BackupDir
}

try {
    Move-Item -Path $StageDir -Destination $InstallDir

    if ($SimulatePostSwapFailure) {
        throw "Simulated post-swap deployment verification failure."
    }

    $InstalledExe = Join-Path $InstallDir "GovernanceV2Desktop.exe"
    $InstalledBridge = Join-Path $InstallDir "implementation\v2\desktop\bridge\core-desktop-bridge.js"
    $InstExeHash = (Get-FileHash $InstalledExe -Algorithm SHA256).Hash
    $InstBridgeHash = (Get-FileHash $InstalledBridge -Algorithm SHA256).Hash

    if ($BuildExeHash -ne $InstExeHash) {
        throw "SHA256 mismatch on GovernanceV2Desktop.exe ($BuildExeHash != $InstExeHash)"
    }
    if ($BuildBridgeHash -ne $InstBridgeHash) {
        throw "SHA256 mismatch on core-desktop-bridge.js ($BuildBridgeHash != $InstBridgeHash)"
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
    throw
}

# 3. Clean up backup ONLY after post-install verification succeeded
if ($BackupDir -and (Test-Path $BackupDir)) {
    Remove-Item -Recurse -Force $BackupDir
    Write-Output "BACKUP_CLEANED=True"
}

if (-not $NoShortcut) {
    $DesktopDir = [Environment]::GetFolderPath("Desktop")
    $StartMenuDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Governance"
    New-Item -ItemType Directory -Path $StartMenuDir -Force | Out-Null

    $WshShell = New-Object -ComObject WScript.Shell
    $DesktopShortcutPath = Join-Path $DesktopDir "Governance.lnk"
    $StartMenuShortcutPath = Join-Path $StartMenuDir "Governance.lnk"

    foreach ($scPath in @($DesktopShortcutPath, $StartMenuShortcutPath)) {
        $Shortcut = $WshShell.CreateShortcut($scPath)
        $Shortcut.TargetPath = $InstalledExe
        $Shortcut.WorkingDirectory = $InstallDir
        $Shortcut.Description = "Governance V2 Native Desktop Workspace"
        $Shortcut.Save()
        Write-Output "SHORTCUT_PATH=$scPath"
    }

    $OldV2Shortcut = Join-Path $DesktopDir "Governance V2 (MVP).lnk"
    if (Test-Path $OldV2Shortcut) {
        $oldSc = $WshShell.CreateShortcut($OldV2Shortcut)
        if ($oldSc.TargetPath -eq $InstalledExe) {
            Remove-Item -Force $OldV2Shortcut
            Write-Output "REMOVED_REDUNDANT_SHORTCUT=$OldV2Shortcut"
        }
    }
}

Write-Output "INSTALL_DIR=$InstallDir"
Write-Output "INSTALLED_EXE=$InstalledExe"
Write-Output "EXE_SHA256=$InstExeHash"
Write-Output "BRIDGE_SHA256=$InstBridgeHash"
Write-Output "PARITY_VERIFIED=True"
