$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$electronExe = Join-Path $repoRoot "node_modules\electron\dist\electron.exe"
$mainJs = Join-Path $repoRoot "apps\desktop\dist\main\index.js"
$workDir = Join-Path $repoRoot "apps\desktop"

if (-not (Test-Path $electronExe)) {
  throw "Electron executable not found at $electronExe. Run npm ci first."
}
if (-not (Test-Path $mainJs)) {
  throw "Desktop app not built at $mainJs. Run npm run build first."
}

$desktopDir = [Environment]::GetFolderPath("Desktop")
$startMenuDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
$targets = @(
  (Join-Path $desktopDir "Governance.lnk"),
  (Join-Path $startMenuDir "Governance.lnk")
)

$wsh = New-Object -ComObject WScript.Shell
foreach ($lnkPath in $targets) {
  $parentDir = Split-Path -Parent $lnkPath
  if (-not (Test-Path $parentDir)) {
    New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
  }
  $shortcut = $wsh.CreateShortcut($lnkPath)
  $shortcut.TargetPath = $electronExe
  $shortcut.Arguments = "`"$mainJs`""
  $shortcut.WorkingDirectory = $workDir
  $shortcut.Description = "Governance — Local-First Multi-Provider AI Agent Workspace"
  $shortcut.Save()
  Write-Output "CREATED_SHORTCUT=$lnkPath"
}
