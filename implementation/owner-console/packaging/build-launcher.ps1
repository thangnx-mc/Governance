# Builds GovernanceLauncher.exe (Windows GUI WinExe) with embedded governance.ico.
$ErrorActionPreference = 'Stop'

$PkgDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DistDir = Join-Path $PkgDir 'dist'
$IconPath = Join-Path $PkgDir 'governance.ico'
$SourcePath = Join-Path $PkgDir 'GovernanceLauncher.cs'
$OutExe = Join-Path $DistDir 'GovernanceLauncher.exe'

if (-not (Test-Path -LiteralPath $IconPath)) {
  node (Join-Path $PkgDir 'generate-icon.js')
  if ($LASTEXITCODE -ne 0) { throw "Failed to generate governance.ico" }
}

$Csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $Csc)) {
  $Csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (-not (Test-Path -LiteralPath $Csc)) {
  throw "C# compiler (csc.exe) not found under .NET Framework v4.0.30319."
}

New-Item -ItemType Directory -Force -Path $DistDir | Out-Null

& $Csc /nologo /target:winexe /optimize+ "/win32icon:$IconPath" "/out:$OutExe" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll $SourcePath
if ($LASTEXITCODE -ne 0) {
  throw "csc.exe failed with exit code $LASTEXITCODE"
}

Write-Output "Built $OutExe"
