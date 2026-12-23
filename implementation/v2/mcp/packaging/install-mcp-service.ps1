<#
.SYNOPSIS
Manages the persistent Governance V2 Always-On MCP background service on Windows.

.DESCRIPTION
Registers, upgrades, starts, stops, verifies, and uninstalls the Governance V2 MCP
background service (`mcp-service-runner.js`) using a Windows Scheduled Task running
under the Owner's Windows identity (`CurrentUser`) so DPAPI-protected OAuth state
and tunnel tokens remain decryptable without LocalSystem privilege escalation.
Never accepts raw secrets as CLI arguments.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('Install', 'Upgrade', 'Uninstall', 'Start', 'Stop', 'Status', 'Verify', 'ProvisionToken')]
  [string]$Action,

  [string]$TaskName = 'GovernanceV2McpService',

  [string]$DataDir = $(Join-Path $env:LOCALAPPDATA 'Governance\v2'),

  [int]$Port = 58110,

  [ValidateSet('named', 'quick', 'none')]
  [string]$TunnelMode = 'named',

  [string]$PublicOrigin = '',

  [string]$NodeExe = $(Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source),

  [switch]$SystemStartup
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$runnerPath = [System.IO.Path]::GetFullPath((Join-Path $scriptDir '..\src\mcp-service-runner.js'))
$lockPath = Join-Path $DataDir 'mcp-service.lock'
$healthPath = Join-Path $DataDir 'mcp-health.json'
$tokenPath = Join-Path $DataDir 'mcp-tunnel-token.dpapi.json'

function Test-IsAdmin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $pr = New-Object Security.Principal.WindowsPrincipal($id)
  return $pr.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-LiveServicePid {
  if (-not (Test-Path $lockPath)) { return $null }
  try {
    $lockObj = Get-Content $lockPath -Raw | ConvertFrom-Json
    if ($lockObj -and $lockObj.pid) {
      $p = Get-Process -Id ([int]$lockObj.pid) -ErrorAction SilentlyContinue
      if ($p) { return [int]$lockObj.pid }
    }
  } catch {}
  return $null
}

if ($Action -eq 'ProvisionToken') {
  if (-not (Test-Path $DataDir)) {
    New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
  }
  $sec = Read-Host 'Enter Cloudflare Named Tunnel token (input hidden)' -AsSecureString
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try {
    $plainToken = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  } finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
  if ([string]::IsNullOrWhiteSpace($plainToken)) {
    throw 'EMPTY_TOKEN: Refusing to store empty tunnel token.'
  }
  if ([string]::IsNullOrWhiteSpace($PublicOrigin)) {
    $PublicOrigin = Read-Host 'Enter stable public HTTPS origin (e.g. https://mcp.example.com)'
  }
  $payloadJson = @{
    token = $plainToken.Trim()
    publicOrigin = $PublicOrigin.Trim().TrimEnd('/')
    updatedAtUtc = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  } | ConvertTo-Json -Compress

  Add-Type -AssemblyName System.Security
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($payloadJson)
  $enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  $wrapper = @{
    schemaVersion = 1
    dpapiScope = 'CurrentUser'
    ciphertextB64 = [Convert]::ToBase64String($enc)
  } | ConvertTo-Json -Depth 4
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($tokenPath, $wrapper, $utf8NoBom)

  $ownerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $systemSid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')
  $acl = New-Object System.Security.AccessControl.FileSecurity
  $acl.SetAccessRuleProtection($true, $false)
  $acl.SetOwner($ownerSid)
  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($ownerSid, 'FullControl', 'Allow')))
  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($systemSid, 'FullControl', 'Allow')))
  Set-Acl -Path $tokenPath -AclObject $acl
  Write-Output "TUNNEL_TOKEN_PROVISIONED=$tokenPath"
  exit 0
}

if ($Action -eq 'Install' -or $Action -eq 'Upgrade') {
  if ([string]::IsNullOrWhiteSpace($NodeExe) -or -not (Test-Path $NodeExe)) {
    throw 'NODE_NOT_FOUND: node.exe is required.'
  }
  if (-not (Test-Path $runnerPath)) {
    throw "RUNNER_NOT_FOUND: $runnerPath"
  }
  if ($SystemStartup -and -not (Test-IsAdmin)) {
    throw 'ELEVATION_REQUIRED: -SystemStartup requires an elevated Administrator session to register AtStartup/S4U tasks.'
  }

  $argList = "`"$runnerPath`" --data-dir `"$DataDir`" --port $Port --tunnel-mode $TunnelMode --start-reason scheduled_task"
  if (-not [string]::IsNullOrWhiteSpace($PublicOrigin)) {
    $argList += " --public-origin `"$PublicOrigin`""
  }

  $taskAction = New-ScheduledTaskAction -Execute $NodeExe -Argument $argList
  $trigger = if ($SystemStartup) { New-ScheduledTaskTrigger -AtStartup } else { New-ScheduledTaskTrigger -AtLogOn -User ([Security.Principal.WindowsIdentity]::GetCurrent().Name) }
  $settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew

  $logonType = if ($SystemStartup) { 'S4U' } else { 'Interactive' }
  $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType $logonType -RunLevel Limited
  Register-ScheduledTask -TaskName $TaskName -Action $taskAction -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
  Write-Output "SCHEDULED_TASK_REGISTERED=$TaskName"
  exit 0
}

if ($Action -eq 'Uninstall') {
  $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($existing) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  }
  Write-Output "SCHEDULED_TASK_UNINSTALLED=$TaskName"
  exit 0
}

if ($Action -eq 'Start') {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($task) {
    Start-ScheduledTask -TaskName $TaskName
    Write-Output "SCHEDULED_TASK_STARTED=$TaskName"
    exit 0
  }
  throw "TASK_NOT_REGISTERED: Scheduled task '$TaskName' is not installed."
}

if ($Action -eq 'Stop') {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($task) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  }
  $livePid = Get-LiveServicePid
  if ($livePid) {
    $stopFile = Join-Path $DataDir 'mcp-service.stop'
    Set-Content -Path $stopFile -Value (Get-Date).ToUniversalTime().ToString('o') -Encoding UTF8
    for ($i = 0; $i -lt 20; $i++) {
      if (-not (Get-Process -Id $livePid -ErrorAction SilentlyContinue)) { break }
      Start-Sleep -Milliseconds 250
    }
    if (Get-Process -Id $livePid -ErrorAction SilentlyContinue) {
      Stop-Process -Id $livePid -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 1
    }
  }
  Write-Output "SERVICE_STOPPED=$TaskName"
  exit 0
}

if ($Action -eq 'Status' -or $Action -eq 'Verify') {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  $livePid = Get-LiveServicePid
  $health = if (Test-Path $healthPath) { Get-Content $healthPath -Raw | ConvertFrom-Json } else { $null }
  $localProbeOk = $false
  try {
    $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/.well-known/oauth-protected-resource" -TimeoutSec 3 -UseBasicParsing
    $localProbeOk = ($resp.StatusCode -eq 200)
  } catch {}
  $summary = [ordered]@{
    taskName = $TaskName
    taskRegistered = [bool]$task
    taskState = if ($task) { [string]$task.State } else { 'NOT_REGISTERED' }
    liveServicePid = $livePid
    localProbeOk = $localProbeOk
    tunnelState = if ($health) { $health.tunnelState } else { 'NOT_CONFIGURED' }
    connectionHealth = if ($health) { $health.connectionHealth } else { 'UNKNOWN' }
    lastHeartbeatUtc = if ($health) { $health.lastHeartbeatUtc } else { $null }
    dimensions = if ($health) { $health.dimensions } else { $null }
  }
  $summary | ConvertTo-Json -Depth 5
  if ($Action -eq 'Verify' -and (-not $livePid -or -not $localProbeOk)) {
    exit 1
  }
  exit 0
}
