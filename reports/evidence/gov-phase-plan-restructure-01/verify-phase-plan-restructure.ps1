[CmdletBinding()]
param(
  [string]$OutputJsonPath = '',
  [switch]$IncludeExternalProtectedPaths,
  [string]$ExternalBrokerTestPath = 'C:\PROJECT\broker-test'
)

$ErrorActionPreference = 'Stop'

# Deterministic repository root resolution (works from any clean checkout)
$repoRoot = $null
try {
  $gitTop = (git rev-parse --show-toplevel 2>$null)
  if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($gitTop)) {
    $repoRoot = (Resolve-Path $gitTop.Trim()).Path
  }
} catch { }
if (-not $repoRoot) {
  $repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
}

Push-Location $repoRoot
try {
  $failures = New-Object System.Collections.Generic.List[string]

  # 1. Active Markdown relative link validation
  $docFiles = @(Get-ChildItem -Path 'docs' -Recurse -File -Filter '*.md' | Where-Object { $_.FullName -notmatch '\\archive\\' })
  $repFiles = @(Get-ChildItem -Path 'reports' -File -Filter 'GOV-PHASE-PLAN-RESTRUCTURE-01-*.md')
  $allFiles = @($docFiles) + @($repFiles) | Sort-Object FullName
  $checkedFilesRel = @($allFiles | ForEach-Object { $_.FullName.Substring($repoRoot.Length + 1).Replace('\', '/') })

  $totalLinks = 0
  $brokenLinks = New-Object System.Collections.Generic.List[string]
  foreach ($f in $allFiles) {
    $dir = $f.DirectoryName
    $content = Get-Content $f.FullName -Raw
    $matches = [regex]::Matches($content, '\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)')
    foreach ($m in $matches) {
      $target = $m.Groups[1].Value
      if ($target -match '^(https?://|mailto:|file://)') { continue }
      $totalLinks++
      $resolved = Join-Path $dir $target
      if (-not (Test-Path $resolved)) {
        $rel = $f.FullName.Substring($repoRoot.Length + 1).Replace('\', '/')
        $brokenLinks.Add("$rel -> $target")
      }
    }
  }
  if ($brokenLinks.Count -gt 0) {
    $failures.Add("Broken relative Markdown links: $($brokenLinks.Count)")
  }

  # 2. Five Phase specifications: existence, 9 mandatory sections, 5-column matrix, 1:1 REQ-* IDs & counts, NOT AUTHORIZED marker
  $expectedReqCounts = @{
    'PHASE-P1-CLOSE-SPEC.md' = 6
    'PHASE-P1B-DESKTOP-FAST-STARTUP-SPEC.md' = 6
    'PHASE-P2A-ASSISTANT-CORE-RUNTIME-SPEC.md' = 6
    'PHASE-P2B-CHANNELS-CALIBRATION-SPEC.md' = 5
    'PHASE-P2C-RUNTIME-ORCHESTRATOR-EXECUTOR-SPEC.md' = 5
  }
  $phaseSpecs = @(Get-ChildItem -Path 'docs\planning\phases' -File -Filter 'PHASE-*.md' | Sort-Object Name)
  if ($phaseSpecs.Count -ne $expectedReqCounts.Count) {
    $failures.Add("Expected $($expectedReqCounts.Count) Phase specs, found $($phaseSpecs.Count)")
  }

  $specDetails = @()
  $incompleteSpecs = 0
  $allMatch1To1 = $true
  $allNotAuthorized = $true
  foreach ($p in $phaseSpecs) {
    $raw = Get-Content $p.FullName -Raw
    $sectionsOk = $true
    for ($i = 1; $i -le 9; $i++) {
      if ($raw -notmatch "(?m)^## $i\. ") { $sectionsOk = $false }
    }
    $matrixOk = ($raw -match '\| Requirement ID \| Acceptance Criterion \| Result \| Evidence Reference \| Verification \|')
    $statusMatch = [regex]::Match($raw, '(?m)^\- \*\*Status:\*\*\s*(.+)$')
    $statusLine = if ($statusMatch.Success) { $statusMatch.Groups[1].Value.Trim() } else { 'UNKNOWN' }
    $hasNotAuthorized = ($statusLine -match 'NOT AUTHORIZED')
    if (-not $hasNotAuthorized) {
      $allNotAuthorized = $false
      $failures.Add("$($p.Name) status line missing NOT AUTHORIZED marker")
    }

    $s3 = (($raw -split '## 4\.')[0] -split '## 3\.')[-1]
    $s6 = (($raw -split '## 7\.')[0] -split '## 6\.')[-1]
    $s7 = (($raw -split '## 8\.')[0] -split '## 7\.')[-1]
    $s9 = ($raw -split '## 9\.')[-1]
    $id3 = @([regex]::Matches($s3, 'REQ-[A-Z0-9]+-\d+') | ForEach-Object { $_.Value } | Sort-Object -Unique)
    $id6 = @([regex]::Matches($s6, 'REQ-[A-Z0-9]+-\d+') | ForEach-Object { $_.Value } | Sort-Object -Unique)
    $id7 = @([regex]::Matches($s7, 'REQ-[A-Z0-9]+-\d+') | ForEach-Object { $_.Value } | Sort-Object -Unique)
    $id9 = @([regex]::Matches($s9, 'REQ-[A-Z0-9]+-\d+') | ForEach-Object { $_.Value } | Sort-Object -Unique)
    $m = (($id3 -join ',') -eq ($id6 -join ',')) -and (($id6 -join ',') -eq ($id7 -join ',')) -and (($id7 -join ',') -eq ($id9 -join ','))
    $expectedCount = $expectedReqCounts[$p.Name]
    $countOk = ($null -ne $expectedCount -and $id3.Count -eq $expectedCount)

    if (-not ($sectionsOk -and $matrixOk)) {
      $incompleteSpecs++
      $failures.Add("$($p.Name) missing required sections (1..9) or 5-column matrix")
    }
    if (-not $m) {
      $allMatch1To1 = $false
      $failures.Add("$($p.Name) REQ-* IDs do not match 1:1 across sections 3,6,7,9")
    }
    if (-not $countOk) {
      $failures.Add("$($p.Name) REQ-* count $($id3.Count) != expected $expectedCount")
    }

    $specDetails += [ordered]@{
      file = "docs/planning/phases/$($p.Name)"
      statusLine = $statusLine
      hasNotAuthorized = $hasNotAuthorized
      sections1To9Complete = $sectionsOk
      hasTraceabilityMatrix = $matrixOk
      reqCount = $id3.Count
      expectedReqCount = $expectedCount
      req1To1Match = $m
      reqIds = $id3
    }
  }

  # 3. Tier 5 canonical path check in DOCUMENTATION-GOVERNANCE.md
  $docGovRaw = Get-Content 'docs\operations\DOCUMENTATION-GOVERNANCE.md' -Raw
  $tier5Ok = ($docGovRaw -match [regex]::Escape('docs/planning/phases/PHASE-*.md'))
  if (-not $tier5Ok) { $failures.Add('DOCUMENTATION-GOVERNANCE.md Tier 5 missing docs/planning/phases/PHASE-*.md') }

  # 4. DEC-015 ordering consistency check
  $phasePlanRaw = Get-Content 'docs\planning\PHASE-PLAN.md' -Raw
  $roadmapRaw = Get-Content 'docs\planning\ROADMAP.md' -Raw
  $p1CloseRaw = Get-Content 'docs\planning\phases\PHASE-P1-CLOSE-SPEC.md' -Raw
  $p1bRaw = Get-Content 'docs\planning\phases\PHASE-P1B-DESKTOP-FAST-STARTUP-SPEC.md' -Raw
  $dec15Ok = (
    ($phasePlanRaw -match 'DEC-015' -and $phasePlanRaw -match 'PENDING EXPLICIT OWNER DECISION') -and
    ($roadmapRaw -match 'DEC-015' -and $roadmapRaw -match 'PENDING EXPLICIT OWNER DECISION') -and
    ($p1CloseRaw -match 'DEC-015' -and $p1CloseRaw -match 'PENDING EXPLICIT OWNER DECISION') -and
    ($p1bRaw -match 'DEC-015' -and $p1bRaw -match 'PENDING EXPLICIT OWNER DECISION')
  )
  if (-not $dec15Ok) { $failures.Add('DEC-015 ordering / PENDING EXPLICIT OWNER DECISION check failed') }

  # 5. GOV-PROCESS-REFORM-01 (8cc2484) pending status check
  $decLogRaw = Get-Content 'docs\decisions\DECISION-LOG.md' -Raw -Encoding UTF8
  $reformPendingOk = ($decLogRaw -match '8cc2484005ff97ad827f9deba0c186d389258b99' -and $decLogRaw -match 'PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE')
  if (-not $reformPendingOk) { $failures.Add('DECISION-LOG.md missing 8cc2484 pending status') }

  # 6. Historical R0/R1/R2 preservation checks
  $fastSpecRaw = Get-Content 'docs\planning\GOV-P1-5-FAST-STARTUP-SPEC.md' -Raw
  $fastRepRaw = Get-Content 'reports\GOV-DIRECT-LAUNCH-FAST-WORKSPACE-RECONCILIATION.md' -Raw
  $r0Intact = ($fastSpecRaw -match '2,198' -and $fastSpecRaw -match '1,228' -and $fastSpecRaw -match '1,201' -and $fastRepRaw -match '2,198' -and $fastRepRaw -match '1,228' -and $fastRepRaw -match '1,201')
  $r1Exists = Test-Path 'reports\evidence\gov-phase-plan-restructure-01\r1-verification-evidence.json'
  $r2Exists = Test-Path 'reports\evidence\gov-phase-plan-restructure-01\r2-verification-evidence.json'
  if (-not $r0Intact) { $failures.Add('R0 historical measurements missing') }
  if (-not ($r1Exists -and $r2Exists)) { $failures.Add('R1 or R2 evidence artifact missing') }

  # 7. Git scope check (zero implementation/ changes)
  $statusLines = @(git status --short)
  $implChanges = @($statusLines | Where-Object { $_ -match '^\s*[AMDR?]+\s+implementation/' })
  if ($implChanges.Count -gt 0) { $failures.Add("Production source changes detected under implementation/: $($implChanges.Count)") }

  # 8. Read-only protected-path metadata (optional external path)
  function Get-ReadOnlyDirMeta([string]$path) {
    if (-not (Test-Path $path)) { return [ordered]@{ path = $path; exists = $false } }
    $items = @(Get-ChildItem -Path $path -Recurse -File -ErrorAction SilentlyContinue)
    $latest = if ($items.Count -gt 0) { ($items | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).LastWriteTimeUtc.ToString('yyyy-MM-ddTHH:mm:ssZ') } else { $null }
    return [ordered]@{ path = $path; exists = $true; fileCount = $items.Count; latestLastWriteTimeUtc = $latest }
  }
  $brokerStateMeta = Get-ReadOnlyDirMeta (Join-Path $repoRoot 'implementation\broker\state')
  $brokerTestMeta = if ($IncludeExternalProtectedPaths) { Get-ReadOnlyDirMeta $ExternalBrokerTestPath } else { [ordered]@{ skipped = $true; reason = 'Pass -IncludeExternalProtectedPaths to inspect external path' } }

  $scriptPathRel = 'reports/evidence/gov-phase-plan-restructure-01/verify-phase-plan-restructure.ps1'
  $scriptSha256 = (Get-FileHash -Path $scriptPathRel -Algorithm SHA256).Hash.ToLowerInvariant()
  $headSha = (git rev-parse HEAD).Trim()
  $originSha = (git rev-parse origin/main).Trim()
  $branchName = (git rev-parse --abbrev-ref HEAD).Trim()

  $exitCode = if ($failures.Count -eq 0) { 0 } else { 1 }
  $result = [ordered]@{
    taskId = 'GOV-PHASE-PLAN-RESTRUCTURE-01-R3'
    executedAtUtc = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    scriptPath = $scriptPathRel
    scriptSha256 = $scriptSha256
    exitCode = $exitCode
    automatedChecksScopeNote = 'Automated checks verify structural, textual, link, and Git-scope invariants only; semantic correctness and architectural adequacy remain manual independent Architect review responsibilities.'
    gitState = [ordered]@{
      branch = $branchName
      head = $headSha
      originMain = $originSha
      headEqualsOriginMain = ($headSha -eq $originSha)
      implementationChangesCount = $implChanges.Count
    }
    markdownLinks = [ordered]@{
      checkedFilesCount = $checkedFilesRel.Count
      checkedFiles = $checkedFilesRel
      totalRelativeLinksChecked = $totalLinks
      brokenLinksCount = $brokenLinks.Count
      brokenLinks = @($brokenLinks)
    }
    phaseSpecs = [ordered]@{
      count = $phaseSpecs.Count
      incompleteSpecs = $incompleteSpecs
      allReq1To1Match = $allMatch1To1
      allNotAuthorized = $allNotAuthorized
      details = $specDetails
    }
    governanceChecks = [ordered]@{
      tier5IncludesPhasesGlob = $tier5Ok
      dec15OrderingConsistent = $dec15Ok
      processReform8cc2484Pending = $reformPendingOk
      r0MeasurementsIntact = $r0Intact
      r1EvidencePresent = $r1Exists
      r2EvidencePresent = $r2Exists
    }
    protectedStateReadOnlyMetadata = [ordered]@{
      limitation = 'Git cannot cryptographically prove non-modification of gitignored (implementation/broker/state/) or out-of-repository (C:\PROJECT\broker-test) directories.'
      brokerState = $brokerStateMeta
      brokerTest = $brokerTestMeta
    }
    failures = @($failures)
  }

  if (-not [string]::IsNullOrWhiteSpace($OutputJsonPath)) {
    $result | ConvertTo-Json -Depth 6 | Set-Content -Path $OutputJsonPath -Encoding UTF8
  }

  Write-Output "SCRIPT_SHA256=$scriptSha256"
  Write-Output "CHECKED_FILES=$($checkedFilesRel.Count) TOTAL_LINKS=$totalLinks BROKEN_LINKS=$($brokenLinks.Count)"
  Write-Output "PHASE_SPECS=$($phaseSpecs.Count) INCOMPLETE_SPECS=$incompleteSpecs ALL_REQ_1TO1=$allMatch1To1 ALL_NOT_AUTH=$allNotAuthorized"
  Write-Output "TIER5_OK=$tier5Ok DEC15_OK=$dec15Ok REFORM_PENDING_OK=$reformPendingOk R0_INTACT=$r0Intact R1_OK=$r1Exists R2_OK=$r2Exists IMPL_CHANGES=$($implChanges.Count)"
  Write-Output "EXIT_CODE=$exitCode"
  if ($failures.Count -gt 0) {
    $failures | ForEach-Object { Write-Output "FAILURE: $_" }
  }
  exit $exitCode
} finally {
  Pop-Location
}
