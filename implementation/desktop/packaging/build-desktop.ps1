# Builds and publishes the official .NET 10 LTS Governance Desktop executables
# (GovernanceHost.exe, GovernanceConsole.exe, Governance.Client.dll) into packaging/dist.
[CmdletBinding()]
param(
  [string]$Configuration = 'Release',
  [string]$Runtime = 'win-x64'
)

$ErrorActionPreference = 'Stop'

$PkgDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DesktopRoot = Split-Path -Parent $PkgDir
$DistDir = Join-Path $PkgDir 'dist'

if (Test-Path -LiteralPath $DistDir) {
  Remove-Item -Recurse -Force -LiteralPath $DistDir
}
New-Item -ItemType Directory -Force -Path $DistDir | Out-Null

$HostProj = Join-Path $DesktopRoot 'src\Governance.Host\Governance.Host.csproj'
$ConsoleProj = Join-Path $DesktopRoot 'src\Governance.Console\Governance.Console.csproj'

Write-Output "Publishing Governance.Host ($Configuration, $Runtime)..."
dotnet publish $HostProj -c $Configuration -r $Runtime --no-self-contained -o $DistDir
if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed for Governance.Host (exit $LASTEXITCODE)." }

Write-Output "Publishing Governance.Console ($Configuration, $Runtime)..."
dotnet publish $ConsoleProj -c $Configuration -r $Runtime --no-self-contained -o $DistDir
if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed for Governance.Console (exit $LASTEXITCODE)." }

$Required = @(
  'GovernanceHost.exe',
  'GovernanceHost.dll',
  'GovernanceHost.runtimeconfig.json',
  'GovernanceHost.deps.json',
  'GovernanceConsole.exe',
  'GovernanceConsole.dll',
  'GovernanceConsole.runtimeconfig.json',
  'GovernanceConsole.deps.json',
  'Governance.Client.dll'
)
foreach ($f in $Required) {
  $p = Join-Path $DistDir $f
  if (-not (Test-Path -LiteralPath $p)) {
    throw "Missing published Desktop artifact: $p"
  }
}

Write-Output "Built official Governance Desktop artifacts in $DistDir"
