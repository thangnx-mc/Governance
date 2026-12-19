param(
    [switch]$SkipBuild,
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Governance\v2\app"),
    [switch]$NoShortcut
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

$running = Get-Process -Name "GovernanceV2Desktop" -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -and ([System.IO.Path]::GetFullPath($_.Path) -like "$InstallDir*")
}
if ($running) {
    throw "GovernanceV2Desktop.exe is currently running under $InstallDir. Close it before updating."
}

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

if (Test-Path $InstallDir) {
    Remove-Item -Recurse -Force $InstallDir
}
New-Item -ItemType Directory -Path (Split-Path -Parent $InstallDir) -Force | Out-Null
Move-Item -Path $StageDir -Destination $InstallDir

$InstalledExe = Join-Path $InstallDir "GovernanceV2Desktop.exe"
$InstalledBridge = Join-Path $InstallDir "implementation\v2\desktop\bridge\core-desktop-bridge.js"

$BuildExeHash = (Get-FileHash $BuildExe -Algorithm SHA256).Hash
$InstExeHash = (Get-FileHash $InstalledExe -Algorithm SHA256).Hash
$BuildBridgeHash = (Get-FileHash $BridgeSrc -Algorithm SHA256).Hash
$InstBridgeHash = (Get-FileHash $InstalledBridge -Algorithm SHA256).Hash

if ($BuildExeHash -ne $InstExeHash) {
    throw "SHA256 mismatch on GovernanceV2Desktop.exe ($BuildExeHash != $InstExeHash)"
}
if ($BuildBridgeHash -ne $InstBridgeHash) {
    throw "SHA256 mismatch on core-desktop-bridge.js ($BuildBridgeHash != $InstBridgeHash)"
}

if (-not $NoShortcut) {
    $DesktopDir = [Environment]::GetFolderPath("Desktop")
    $ShortcutPath = Join-Path $DesktopDir "Governance V2 (MVP).lnk"
    $WshShell = New-Object -ComObject WScript.Shell
    $Shortcut = $WshShell.CreateShortcut($ShortcutPath)
    $Shortcut.TargetPath = $InstalledExe
    $Shortcut.WorkingDirectory = $InstallDir
    $Shortcut.Description = "Governance V2 Native Desktop Workspace MVP"
    $Shortcut.Save()
    Write-Output "SHORTCUT_PATH=$ShortcutPath"
}

Write-Output "INSTALL_DIR=$InstallDir"
Write-Output "INSTALLED_EXE=$InstalledExe"
Write-Output "EXE_SHA256=$InstExeHash"
Write-Output "BRIDGE_SHA256=$InstBridgeHash"
Write-Output "PARITY_VERIFIED=True"
