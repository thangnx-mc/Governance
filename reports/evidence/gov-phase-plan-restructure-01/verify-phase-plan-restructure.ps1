[CmdletBinding()]
param(
  [string]$BaselineSha = '69f9c7f5aa26a83c152e876e51e85c2e27c47fe3',
  [ValidateSet('PostPushAcceptance','PrePushEvidenceExport')]
  [string]$VerificationMode = 'PostPushAcceptance',
  [string]$OutputJsonPath = '',
  [switch]$IncludeExternalProtectedPaths,
  [string]$ExternalBrokerTestPath = 'C:\PROJECT\broker-test'
)

$ErrorActionPreference = 'Stop'
$utf8Strict = [System.Text.UTF8Encoding]::new($false, $true)
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)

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

$ioMode = if ([string]::IsNullOrWhiteSpace($OutputJsonPath)) { 'READ_ONLY' } else { 'EVIDENCE_EXPORT_WRITE' }

Push-Location $repoRoot
try {
  $failures = New-Object System.Collections.Generic.List[string]

  # Normalize OutputJsonPath to repo-relative forward-slash path (if provided) so script's own export file is separated from pre-existing dirtiness
  $normalizedOutputRel = ''
  if (-not [string]::IsNullOrWhiteSpace($OutputJsonPath)) {
    if ([System.IO.Path]::IsPathRooted($OutputJsonPath)) {
      $fullOut = [System.IO.Path]::GetFullPath($OutputJsonPath)
      if ($fullOut.StartsWith($repoRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
        $normalizedOutputRel = $fullOut.Substring($repoRoot.Length + 1).Replace('\', '/')
      }
    } else {
      $normalizedOutputRel = $OutputJsonPath.Trim().TrimStart('.','/','\').Replace('\', '/')
    }
  }

  # 0. Git commit-range & working-tree checks
  $headSha = (git rev-parse HEAD).Trim()
  $originSha = ''
  try {
    $o = (git rev-parse origin/main 2>$null)
    if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($o)) { $originSha = $o.Trim() }
  } catch { }
  $branchName = (git rev-parse --abbrev-ref HEAD).Trim()
  $headEqualsOriginMain = (-not [string]::IsNullOrWhiteSpace($originSha) -and ($headSha -eq $originSha))

  $baselineValid = $false
  $committedChangedFiles = @()
  $committedImplChanges = @()
  try {
    $null = (git rev-parse --verify "$BaselineSha^{commit}" 2>$null)
    if ($LASTEXITCODE -eq 0) {
      $baselineValid = $true
      $diffOut = @(git diff --name-only "$BaselineSha..HEAD")
      $committedChangedFiles = @($diffOut | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | ForEach-Object { $_.Trim().Replace('\', '/') })
      $committedImplChanges = @($committedChangedFiles | Where-Object { $_ -match '^implementation/' })
    } else {
      $failures.Add("Baseline SHA not found in repository: $BaselineSha")
    }
  } catch {
    $failures.Add("Failed to inspect baseline SHA $BaselineSha")
  }

  if ($committedImplChanges.Count -gt 0) {
    $failures.Add("Committed production source changes detected under implementation/ since ${BaselineSha}: $($committedImplChanges.Count)")
  }

  $statusLines = @(git status --short)
  $rawWorkingTreeClean = ($statusLines.Count -eq 0)
  $preExistingDirtyLines = @(
    $statusLines | Where-Object {
      $line = $_
      if ([string]::IsNullOrWhiteSpace($normalizedOutputRel)) { return $true }
      $pathPart = ($line.Substring(3)).Trim().Replace('\', '/')
      return ($pathPart -ne $normalizedOutputRel)
    }
  )
  $workingTreeClean = ($preExistingDirtyLines.Count -eq 0)
  $uncommittedImplChanges = @($statusLines | Where-Object { $_ -match '^\s*[AMDR?]+\s+implementation/' })
  if ($uncommittedImplChanges.Count -gt 0) {
    $failures.Add("Uncommitted production source changes detected under implementation/: $($uncommittedImplChanges.Count)")
  }

  if ($VerificationMode -eq 'PostPushAcceptance') {
    if (-not $workingTreeClean) {
      $failures.Add("PostPushAcceptance requires clean working tree (dirty entries excluding explicit export: $($preExistingDirtyLines.Count))")
    }
    if (-not $headEqualsOriginMain) {
      $failures.Add("PostPushAcceptance requires HEAD == origin/main (HEAD=$headSha, origin/main=$originSha)")
    }
  }

  # 1. Active Markdown relative link validation + strict UTF-8 & mojibake validation
  $docFiles = @()
  if (Test-Path 'docs') {
    $docFiles = @(Get-ChildItem -Path 'docs' -Recurse -File -Filter '*.md' | Where-Object { $_.FullName -notmatch '\\archive\\' })
  }
  $repFiles = @()
  if (Test-Path 'reports') {
    $repFiles = @(Get-ChildItem -Path 'reports' -File -Filter 'GOV-PHASE-PLAN-RESTRUCTURE-01-*.md')
  }
  $allFiles = @($docFiles) + @($repFiles) | Sort-Object FullName
  $checkedFilesRel = @($allFiles | ForEach-Object { $_.FullName.Substring($repoRoot.Length + 1).Replace('\', '/') })

  $utf8Errors = New-Object System.Collections.Generic.List[string]
  $mojibakeErrors = New-Object System.Collections.Generic.List[string]
  $mojibakeRegex = '(\u00e2\u20ac\u201d|\u00e2\u2020\u2019|\u00c3\u2014|\u00c2[\u0080-\u00bf])'

  $jsonCheckFiles = @()
  if (Test-Path 'reports\evidence\gov-phase-plan-restructure-01') {
    $jsonCheckFiles = @(Get-ChildItem -Path 'reports\evidence\gov-phase-plan-restructure-01' -File -Filter '*.json')
  }
  foreach ($jf in $jsonCheckFiles) {
    $relJ = $jf.FullName.Substring($repoRoot.Length + 1).Replace('\', '/')
    try {
      $jText = [System.IO.File]::ReadAllText($jf.FullName, $utf8Strict)
      if (($jf.Name -in @('r4-verification-evidence.json','r4-reconciled-verification-evidence.json')) -and $jText -match $mojibakeRegex) {
        $mojibakeErrors.Add($relJ)
      }
    } catch {
      $utf8Errors.Add($relJ)
    }
  }

  $totalLinks = 0
  $brokenLinks = New-Object System.Collections.Generic.List[string]
  foreach ($f in $allFiles) {
    $rel = $f.FullName.Substring($repoRoot.Length + 1).Replace('\', '/')
    $dir = $f.DirectoryName
    $content = $null
    try {
      $content = [System.IO.File]::ReadAllText($f.FullName, $utf8Strict)
      if ($content -match $mojibakeRegex) { $mojibakeErrors.Add($rel) }
    } catch {
      $utf8Errors.Add($rel)
      continue
    }
    $matches = [regex]::Matches($content, '\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)')
    foreach ($m in $matches) {
      $target = $m.Groups[1].Value
      if ($target -match '^(https?://|mailto:|file://)') { continue }
      $totalLinks++
      $resolved = Join-Path $dir $target
      if (-not (Test-Path $resolved)) {
        $brokenLinks.Add("$rel -> $target")
      }
    }
  }
  if ($brokenLinks.Count -gt 0) { $failures.Add("Broken relative Markdown links: $($brokenLinks.Count)") }
  if ($utf8Errors.Count -gt 0) { $failures.Add("Invalid UTF-8 files: $($utf8Errors.Count)") }
  if ($mojibakeErrors.Count -gt 0) { $failures.Add("Mojibake detected in files: $($mojibakeErrors.Count)") }

  # 2. Five Phase specifications: existence, 9 mandatory sections, 5-column matrix, 1:1 REQ-* IDs & counts, NOT AUTHORIZED marker
  $expectedReqCounts = @{
    'PHASE-P1-CLOSE-SPEC.md' = 6
    'PHASE-P1B-DESKTOP-FAST-STARTUP-SPEC.md' = 6
    'PHASE-P2A-ASSISTANT-CORE-RUNTIME-SPEC.md' = 6
    'PHASE-P2B-CHANNELS-CALIBRATION-SPEC.md' = 5
    'PHASE-P2C-RUNTIME-ORCHESTRATOR-EXECUTOR-SPEC.md' = 5
  }
  $phaseSpecs = @()
  if (Test-Path 'docs\planning\phases') {
    $phaseSpecs = @(Get-ChildItem -Path 'docs\planning\phases' -File -Filter 'PHASE-*-SPEC.md' | Sort-Object Name)
  }
  if ($phaseSpecs.Count -ne $expectedReqCounts.Count) {
    $failures.Add("Expected $($expectedReqCounts.Count) Phase specs, found $($phaseSpecs.Count)")
  }

  $specDetails = @()
  $incompleteSpecs = 0
  $allMatch1To1 = $true
  $allNotAuthorized = $true
  foreach ($p in $phaseSpecs) {
    $raw = [System.IO.File]::ReadAllText($p.FullName, $utf8Strict)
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

  # 3. Tier 5 canonical path check
  $docGovPath = 'docs\operations\DOCUMENTATION-GOVERNANCE.md'
  $tier5Ok = $false
  if (Test-Path $docGovPath) {
    $docGovRaw = [System.IO.File]::ReadAllText((Resolve-Path $docGovPath).Path, $utf8Strict)
    $tier5Ok = ($docGovRaw -match [regex]::Escape('docs/planning/phases/PHASE-*.md'))
  }
  if (-not $tier5Ok) { $failures.Add('DOCUMENTATION-GOVERNANCE.md Tier 5 missing docs/planning/phases/PHASE-*.md') }

  # 4. DEC-015 ordering consistency check
  $dec15Paths = @(
    'docs\planning\PHASE-PLAN.md',
    'docs\planning\ROADMAP.md',
    'docs\planning\phases\PHASE-P1-CLOSE-SPEC.md',
    'docs\planning\phases\PHASE-P1B-DESKTOP-FAST-STARTUP-SPEC.md'
  )
  $dec15Ok = $true
  foreach ($dp in $dec15Paths) {
    if (-not (Test-Path $dp)) { $dec15Ok = $false; break }
    $dRaw = [System.IO.File]::ReadAllText((Resolve-Path $dp).Path, $utf8Strict)
    if (-not ($dRaw -match 'DEC-015' -and $dRaw -match 'PENDING EXPLICIT OWNER DECISION')) {
      $dec15Ok = $false
    }
  }
  if (-not $dec15Ok) { $failures.Add('DEC-015 ordering / PENDING EXPLICIT OWNER DECISION check failed') }

  # 5. GOV-PROCESS-REFORM-01 (8cc2484) pending status check
  $decLogPath = 'docs\decisions\DECISION-LOG.md'
  $reformPendingOk = $false
  if (Test-Path $decLogPath) {
    $decLogRaw = [System.IO.File]::ReadAllText((Resolve-Path $decLogPath).Path, $utf8Strict)
    $reformPendingOk = ($decLogRaw -match '8cc2484005ff97ad827f9deba0c186d389258b99' -and $decLogRaw -match 'PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE')
  }
  if (-not $reformPendingOk) { $failures.Add('DECISION-LOG.md missing 8cc2484 pending status') }

  # 6. Historical R0/R1/R2/R3 preservation checks
  $fastSpecPath = 'docs\planning\GOV-P1-5-FAST-STARTUP-SPEC.md'
  $fastRepPath = 'reports\GOV-DIRECT-LAUNCH-FAST-WORKSPACE-RECONCILIATION.md'
  $r0Intact = $false
  if ((Test-Path $fastSpecPath) -and (Test-Path $fastRepPath)) {
    $fastSpecRaw = [System.IO.File]::ReadAllText((Resolve-Path $fastSpecPath).Path, $utf8Strict)
    $fastRepRaw = [System.IO.File]::ReadAllText((Resolve-Path $fastRepPath).Path, $utf8Strict)
    $r0Intact = ($fastSpecRaw -match '2,198' -and $fastSpecRaw -match '1,228' -and $fastSpecRaw -match '1,201' -and $fastRepRaw -match '2,198' -and $fastRepRaw -match '1,228' -and $fastRepRaw -match '1,201')
  }
  $r1Exists = Test-Path 'reports\evidence\gov-phase-plan-restructure-01\r1-verification-evidence.json'
  $r2Exists = Test-Path 'reports\evidence\gov-phase-plan-restructure-01\r2-verification-evidence.json'
  $r3Exists = Test-Path 'reports\evidence\gov-phase-plan-restructure-01\r3-verification-evidence.json'
  if (-not $r0Intact) { $failures.Add('R0 historical measurements missing') }
  if (-not ($r1Exists -and $r2Exists -and $r3Exists)) { $failures.Add('R1, R2, or R3 evidence artifact missing') }

  # 7. Read-only protected-path metadata (optional external path)
  function Get-ReadOnlyDirMeta([string]$path) {
    if (-not (Test-Path $path)) { return [ordered]@{ path = $path; exists = $false } }
    $items = @(Get-ChildItem -Path $path -Recurse -File -ErrorAction SilentlyContinue)
    $latest = if ($items.Count -gt 0) { ($items | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).LastWriteTimeUtc.ToString('yyyy-MM-ddTHH:mm:ssZ') } else { $null }
    return [ordered]@{ path = $path; exists = $true; fileCount = $items.Count; latestLastWriteTimeUtc = $latest }
  }
  $brokerStateMeta = Get-ReadOnlyDirMeta (Join-Path $repoRoot 'implementation\broker\state')
  $brokerTestMeta = if ($IncludeExternalProtectedPaths) { Get-ReadOnlyDirMeta $ExternalBrokerTestPath } else { [ordered]@{ skipped = $true; reason = 'Pass -IncludeExternalProtectedPaths to inspect external path' } }

  $scriptPathRel = 'reports/evidence/gov-phase-plan-restructure-01/verify-phase-plan-restructure.ps1'
  $scriptSha256 = if (Test-Path $scriptPathRel) { (Get-FileHash -Path $scriptPathRel -Algorithm SHA256).Hash.ToLowerInvariant() } else { '' }

  $exitCode = if ($failures.Count -eq 0) { 0 } else { 1 }
  $result = [ordered]@{
    taskId = 'GOV-PHASE-PLAN-RESTRUCTURE-01-R4-RECONCILED'
    executedAtUtc = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    verificationMode = $VerificationMode
    ioMode = $ioMode
    scriptPath = $scriptPathRel
    scriptSha256 = $scriptSha256
    exitCode = $exitCode
    automatedChecksScopeNote = 'Automated checks verify structural, textual, UTF-8 encoding, link, and Git commit-range/working-tree invariants only; semantic correctness and architectural adequacy remain manual independent Architect review responsibilities.'
    gitState = [ordered]@{
      branch = $branchName
      baselineSha = $BaselineSha
      baselineValid = $baselineValid
      headSha = $headSha
      originMain = $originSha
      headEqualsOriginMain = $headEqualsOriginMain
      committedChangedFilesCount = $committedChangedFiles.Count
      committedChangedFiles = $committedChangedFiles
      committedImplChangesCount = $committedImplChanges.Count
      uncommittedImplChangesCount = $uncommittedImplChanges.Count
      rawWorkingTreeClean = $rawWorkingTreeClean
      workingTreeClean = $workingTreeClean
      excludedExportOutputPath = $normalizedOutputRel
    }
    utf8Validation = [ordered]@{
      checkedMarkdownAndJsonCount = ($allFiles.Count + $jsonCheckFiles.Count)
      invalidUtf8Count = $utf8Errors.Count
      invalidUtf8Files = @($utf8Errors)
      mojibakeCount = $mojibakeErrors.Count
      mojibakeFiles = @($mojibakeErrors)
      passed = ($utf8Errors.Count -eq 0 -and $mojibakeErrors.Count -eq 0)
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
      r3EvidencePresent = $r3Exists
    }
    protectedStateReadOnlyMetadata = [ordered]@{
      limitation = 'Git cannot cryptographically prove non-modification of gitignored (implementation/broker/state/) or out-of-repository (C:\PROJECT\broker-test) directories.'
      brokerState = $brokerStateMeta
      brokerTest = $brokerTestMeta
    }
    failures = @($failures)
  }

  if ($ioMode -eq 'EVIDENCE_EXPORT_WRITE') {
    $outFull = if ([System.IO.Path]::IsPathRooted($OutputJsonPath)) { $OutputJsonPath } else { Join-Path $repoRoot $OutputJsonPath }
    [System.IO.File]::WriteAllText($outFull, ($result | ConvertTo-Json -Depth 6), $utf8NoBom)
  }

  Write-Output "VERIFICATION_MODE=$VerificationMode IO_MODE=$ioMode"
  Write-Output "SCRIPT_SHA256=$scriptSha256"
  Write-Output "BASELINE_SHA=$BaselineSha HEAD_SHA=$headSha ORIGIN_MAIN=$originSha HEAD_EQUALS_ORIGIN_MAIN=$headEqualsOriginMain"
  Write-Output "COMMITTED_CHANGED_FILES=$($committedChangedFiles.Count) COMMITTED_IMPL_CHANGES=$($committedImplChanges.Count) UNCOMMITTED_IMPL_CHANGES=$($uncommittedImplChanges.Count) WORKING_TREE_CLEAN=$workingTreeClean"
  Write-Output "UTF8_INVALID=$($utf8Errors.Count) MOJIBAKE=$($mojibakeErrors.Count)"
  Write-Output "CHECKED_FILES=$($checkedFilesRel.Count) TOTAL_LINKS=$totalLinks BROKEN_LINKS=$($brokenLinks.Count)"
  Write-Output "PHASE_SPECS=$($phaseSpecs.Count) INCOMPLETE_SPECS=$incompleteSpecs ALL_REQ_1TO1=$allMatch1To1 ALL_NOT_AUTH=$allNotAuthorized"
  Write-Output "TIER5_OK=$tier5Ok DEC15_OK=$dec15Ok REFORM_PENDING_OK=$reformPendingOk R0_INTACT=$r0Intact R1_OK=$r1Exists R2_OK=$r2Exists R3_OK=$r3Exists"
  Write-Output "EXIT_CODE=$exitCode"
  if ($failures.Count -gt 0) {
    $failures | ForEach-Object { Write-Output "FAILURE: $_" }
  }
  exit $exitCode
} finally {
  Pop-Location
}
