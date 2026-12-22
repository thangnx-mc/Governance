param(
  [ValidateSet('PreCommit', 'PostPush', 'SelfTest')]
  [string]$Mode = 'PreCommit',
  [string]$RepoRoot = 'C:\PROJECT\Governance',
  [string]$AuditBaselineSha = '765983719cd628dac672bb49959789366e2c384f',
  [string]$BaselineSha = '41529b1f0422f8ef46c271c7c87b35136d781319',
  [string]$RemediationC1Sha = '868097719e5cbab0d37c8c74fc73cd50349ef238',
  [string]$RemediationC2Sha = '0b86683f03ae0bafe3afc51d3a9c241477078ab9',
  [string]$ExternalOutputDir = ''
)

$ErrorActionPreference = 'Stop'
$utf8Strict = [System.Text.UTF8Encoding]::new($false, $true)
$scriptPath = $MyInvocation.MyCommand.Path
$scriptSha256 = (Get-FileHash -Path $scriptPath -Algorithm SHA256).Hash.ToLowerInvariant()

function Read-StrictUtf8([string]$Path) {
  return [System.IO.File]::ReadAllText($Path, $utf8Strict)
}

function Get-ImplChangeSummary([string]$TargetRepoRoot, [string]$CompareBaseSha) {
  Push-Location $TargetRepoRoot
  try {
    $committedLines = @(git diff --name-status --find-renames --find-copies "$CompareBaseSha..HEAD" -- implementation/ | Where-Object { $_ -and $_.Trim().Length -gt 0 })
    $uncommittedLines = @(git status --porcelain=v1 -- implementation/ | Where-Object { $_ -and $_.Trim().Length -gt 0 })
    return [pscustomobject]@{
      CommittedLines = $committedLines
      CommittedCount = $committedLines.Count
      UncommittedLines = $uncommittedLines
      UncommittedCount = $uncommittedLines.Count
      TotalCount = ($committedLines.Count + $uncommittedLines.Count)
    }
  } finally {
    Pop-Location
  }
}

if ($Mode -eq 'SelfTest') {
  if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    throw 'LOCALAPPDATA is required for SelfTest controlled workspace.'
  }
  $testBase = Join-Path $env:LOCALAPPDATA 'Governance\v2\test-workspace\gov-p1-5'
  if (-not (Test-Path $testBase)) { New-Item -ItemType Directory -Path $testBase -Force | Out-Null }
  $fixtureDir = Join-Path $testBase ("spec-audit-selftest-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
  $results = @()

  try {
    New-Item -ItemType Directory -Path $fixtureDir -Force | Out-Null
    Push-Location $fixtureDir
    git init -q
    git config user.email "selftest@local"
    git config user.name "SelfTest"
    New-Item -ItemType Directory -Path (Join-Path $fixtureDir 'docs') -Force | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $fixtureDir 'implementation\v2\core') -Force | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $fixtureDir 'docs\README.md'), "# Doc`n", $utf8Strict)
    [System.IO.File]::WriteAllText((Join-Path $fixtureDir 'implementation\v2\core\base.js'), "// base`n", $utf8Strict)
    git add -A
    git commit -q -m "base"
    $baseSha = (git rev-parse HEAD).Trim()

    # Case 1: Clean doc-only commit
    [System.IO.File]::WriteAllText((Join-Path $fixtureDir 'docs\README.md'), "# Doc v2`n", $utf8Strict)
    git add docs/README.md
    git commit -q -m "doc only"
    $c1 = Get-ImplChangeSummary $fixtureDir $baseSha
    $results += [pscustomobject]@{ Case = '1_clean_doc_only'; Pass = ($c1.TotalCount -eq 0); Committed = $c1.CommittedCount; Uncommitted = $c1.UncommittedCount }

    # Case 2: Committed Add under implementation/
    [System.IO.File]::WriteAllText((Join-Path $fixtureDir 'implementation\v2\core\added.js'), "// added`n", $utf8Strict)
    git add implementation/v2/core/added.js
    git commit -q -m "add impl"
    $c2 = Get-ImplChangeSummary $fixtureDir $baseSha
    $results += [pscustomobject]@{ Case = '2_committed_add'; Pass = ($c2.CommittedCount -eq 1 -and ($c2.CommittedLines -join ';') -match '^A\s+'); Committed = $c2.CommittedCount; Uncommitted = $c2.UncommittedCount }

    # Case 3: Committed Modify under implementation/
    [System.IO.File]::WriteAllText((Join-Path $fixtureDir 'implementation\v2\core\base.js'), "// modified`n", $utf8Strict)
    git add implementation/v2/core/base.js
    git commit -q -m "modify impl"
    $c3 = Get-ImplChangeSummary $fixtureDir $baseSha
    $results += [pscustomobject]@{ Case = '3_committed_modify'; Pass = ($c3.CommittedCount -eq 2 -and ($c3.CommittedLines -join ';') -match 'M\s+implementation/v2/core/base\.js'); Committed = $c3.CommittedCount; Uncommitted = $c3.UncommittedCount }

    # Case 4: Committed Rename under implementation/
    git mv implementation/v2/core/added.js implementation/v2/core/renamed.js
    git commit -q -m "rename impl"
    $b3 = (git rev-parse HEAD~1).Trim()
    $c4 = Get-ImplChangeSummary $fixtureDir $b3
    $results += [pscustomobject]@{ Case = '4_committed_rename'; Pass = ($c4.CommittedCount -eq 1 -and ($c4.CommittedLines -join ';') -match '^R\d*\s+'); Committed = $c4.CommittedCount; Uncommitted = $c4.UncommittedCount }

    # Case 5: Committed Delete under implementation/
    git rm -q implementation/v2/core/renamed.js
    git commit -q -m "delete impl"
    $b4 = (git rev-parse HEAD~1).Trim()
    $c5 = Get-ImplChangeSummary $fixtureDir $b4
    $results += [pscustomobject]@{ Case = '5_committed_delete'; Pass = ($c5.CommittedCount -eq 1 -and ($c5.CommittedLines -join ';') -match '^D\s+'); Committed = $c5.CommittedCount; Uncommitted = $c5.UncommittedCount }

    # Case 6: Uncommitted change under implementation/
    [System.IO.File]::WriteAllText((Join-Path $fixtureDir 'implementation\v2\core\untracked.js'), "// dirty`n", $utf8Strict)
    $c6 = Get-ImplChangeSummary $fixtureDir $baseSha
    $results += [pscustomobject]@{ Case = '6_uncommitted_impl'; Pass = ($c6.UncommittedCount -eq 1 -and $c6.TotalCount -ge 1); Committed = $c6.CommittedCount; Uncommitted = $c6.UncommittedCount }
  } finally {
    Pop-Location -ErrorAction SilentlyContinue
    if (Test-Path $fixtureDir) { Remove-Item -Path $fixtureDir -Recurse -Force }
  }

  $allSelfOk = (($results | Where-Object { -not $_.Pass }).Count -eq 0)
  Write-Host "MODE=SelfTest"
  Write-Host "SCRIPT_SHA256=$scriptSha256"
  foreach ($r in $results) {
    Write-Host "SELFTEST_$($r.Case)=$($r.Pass) (Committed=$($r.Committed), Uncommitted=$($r.Uncommitted))"
  }
  Write-Host "SELFTEST_ALL_PASSED=$allSelfOk"
  if (-not $allSelfOk) { exit 1 }
  exit 0
}

Set-Location $RepoRoot

$headSha = (git rev-parse HEAD).Trim()
$originMainSha = (git rev-parse origin/main).Trim()
$branchName = (git rev-parse --abbrev-ref HEAD).Trim()
$statusLines = @(git status --short | Where-Object { $_ -and $_.Trim().Length -gt 0 })

$implSummary = Get-ImplChangeSummary $RepoRoot $BaselineSha
$implAuditSummary = Get-ImplChangeSummary $RepoRoot $AuditBaselineSha

$p1SpecPath = Join-Path $RepoRoot 'docs\planning\phases\PHASE-1-SPEC.md'
$p2SpecPath = Join-Path $RepoRoot 'docs\planning\phases\PHASE-2-SPEC.md'
$decLogPath = Join-Path $RepoRoot 'docs\decisions\DECISION-LOG.md'
$adrIdxPath = Join-Path $RepoRoot 'docs\decisions\ADR-INDEX.md'

$p1Text = Read-StrictUtf8 $p1SpecPath
$p2Text = Read-StrictUtf8 $p2SpecPath
$decText = Read-StrictUtf8 $decLogPath
$adrText = Read-StrictUtf8 $adrIdxPath

# 1. PHASE-1-SPEC.md mandatory sections 1..9
$missingSections = @()
for ($s = 1; $s -le 9; $s++) {
  if ($p1Text -notmatch "(?m)^##\s+$s\.\s+") { $missingSections += $s }
}

# 2. Unique REQ-P1-* IDs and 11 mandatory fields per REQ-P1-*
$reqMatches = [regex]::Matches($p1Text, '(?m)^###\s+`(REQ-P1-\d{3})`')
$reqHeaderIds = @($reqMatches | ForEach-Object { $_.Groups[1].Value })
$uniqueReqIds = @($reqHeaderIds | Sort-Object -Unique)

$requiredFields = @(
  'Requirement ID:',
  'Statement:',
  'Rationale:',
  'Implementation Location / Component:',
  'Dependencies:',
  'Required Behavior:',
  'Failure Behavior:',
  'Security Implications:',
  'Verification Procedure:',
  'Objective Acceptance Criteria:',
  'Evidence Artifact Requirements:'
)

$missingReqFields = @()
for ($i = 0; $i -lt $reqMatches.Count; $i++) {
  $start = $reqMatches[$i].Index
  $end = if ($i + 1 -lt $reqMatches.Count) { $reqMatches[$i + 1].Index } else { $p1Text.IndexOf('## 4.') }
  $block = $p1Text.Substring($start, $end - $start)
  $rid = $reqMatches[$i].Groups[1].Value
  foreach ($rf in $requiredFields) {
    $escaped = [regex]::Escape("**$rf**")
    if ($block -notmatch $escaped) {
      $missingReqFields += "$rid missing $rf"
    }
  }
}

# 3. 1:1 parity across Sec 3, Sec 6, Sec 7, Sec 9
$sec6Start = $p1Text.IndexOf('## 6.')
$sec7Start = $p1Text.IndexOf('## 7.')
$sec8Start = $p1Text.IndexOf('## 8.')
$sec9Start = $p1Text.IndexOf('## 9.')

$sec6Ids = @(([regex]'REQ-P1-\d{3}').Matches($p1Text.Substring($sec6Start, $sec7Start - $sec6Start)) | ForEach-Object { $_.Value } | Sort-Object -Unique)
$sec7Ids = @(([regex]'REQ-P1-\d{3}').Matches($p1Text.Substring($sec7Start, $sec8Start - $sec7Start)) | ForEach-Object { $_.Value } | Sort-Object -Unique)
$sec9Ids = @(([regex]'REQ-P1-\d{3}').Matches($p1Text.Substring($sec9Start)) | ForEach-Object { $_.Value } | Sort-Object -Unique)

$parityOk = (
  (($uniqueReqIds -join ',') -eq ($sec6Ids -join ',')) -and
  (($uniqueReqIds -join ',') -eq ($sec7Ids -join ',')) -and
  (($uniqueReqIds -join ',') -eq ($sec9Ids -join ',')) -and
  ($reqHeaderIds.Count -eq $uniqueReqIds.Count)
)

# 4. Finding 1: MCP Protocol Version & Streamable HTTP compatibility
$mcpTransportVersionOk = (
  ($p1Text -match '2025-03-26') -and
  ($p1Text -match '2025-06-18') -and
  ($p1Text -match '2024-11-05') -and
  ($p1Text -match 'Streamable HTTP was introduced in') -and
  ($p1Text -match 'reject `2024-11-05`')
)

# 5. Finding 2: Origin validation & DNS rebinding protection
$originValidationOk = (
  ($p1Text -match 'CORS headers alone are NOT sufficient') -and
  ($p1Text -match 'FORBIDDEN_ORIGIN') -and
  ($p1Text -match 'trusted Origin') -and
  ($p1Text -match 'untrusted Origin') -and
  ($p1Text -match 'malformed Origin') -and
  ($p1Text -match 'missing Origin') -and
  ($p1Text -match 'DNS-rebinding')
)

# 6. Finding 4: Sequential Testing Matrix numbering (1..9)
$sec7Text = $p1Text.Substring($sec7Start, $sec8Start - $sec7Start)
$catNums = @([regex]::Matches($sec7Text, '(?m)^\|\s*\*\*(\d+)\.\s+') | ForEach-Object { [int]$_.Groups[1].Value })
$testMatrixSequentialOk = (($catNums -join ',') -eq '1,2,3,4,5,6,7,8,9')

# 7. Vague wording & authorization / numeric phase checks
$vagueTerms = @('works correctly', 'secure enough', 'fast enough', 'fully integrated')
$foundVague = @($vagueTerms | Where-Object { $p1Text -match [regex]::Escape($_) })
$p1NotAuthorized = ($p1Text -match 'PROPOSED — NOT AUTHORIZED FOR IMPLEMENTATION')
$p2OnHold = ($p2Text -match 'ON HOLD') -and ($p2Text -match 'NOT AUTHORIZED')
$p2ReqIds = @(([regex]'REQ-P2-\d{3}').Matches($p2Text) | ForEach-Object { $_.Value } | Sort-Object -Unique)

# 8. Referenced DEC / ADR existence
$citedDecs = @(([regex]'DEC-\d{3}').Matches($p1Text) | ForEach-Object { $_.Value } | Sort-Object -Unique)
$citedAdrs = @(([regex]'ADR-\d{3}').Matches($p1Text) | ForEach-Object { $_.Value } | Sort-Object -Unique)
$missingDecs = @($citedDecs | Where-Object { $decText -notmatch [regex]::Escape($_) })
$missingAdrs = @($citedAdrs | Where-Object { $adrText -notmatch [regex]::Escape($_) })

# 9. Markdown links & UTF-8 / mojibake across active docs + audit/remediation/closure reports
$targets = @()
$targets += Get-ChildItem -Path (Join-Path $RepoRoot 'docs') -Recurse -Filter *.md | Where-Object { $_.FullName -notmatch '\\docs\\archive\\' }
foreach ($rep in @(
  'reports\GOV-PHASE-1-FINAL-SPECIFICATION-AUDIT-REPORT.md',
  'reports\GOV-PHASE-1-FINAL-AUDIT-REMEDIATION-01-REPORT.md',
  'reports\GOV-PHASE-1-FINAL-AUDIT-CLOSURE-01-REPORT.md',
  'reports\p1\GOV-P1-0-FEASIBILITY-REPORT.md'
)) {
  $rp = Join-Path $RepoRoot $rep
  if (Test-Path $rp) { $targets += Get-Item $rp }
}

$brokenLinks = @()
$utf8Errors = @()
$mojibake = @()
$linkRx = [regex]'\[[^\]]+\]\(([^)#]+)(?:#[^)]*)?\)'

foreach ($f in $targets) {
  try {
    $txt = Read-StrictUtf8 $f.FullName
  } catch {
    $utf8Errors += $f.FullName
    continue
  }
  if ($txt -match '\u00E2\u20AC|\u00C3\u00A2|\uFFFD') {
    $mojibake += $f.FullName
  }
  foreach ($m in $linkRx.Matches($txt)) {
    $rel = $m.Groups[1].Value.Trim()
    if ($rel -match '^(https?:|mailto:|file:)') { continue }
    $resolved = [System.IO.Path]::GetFullPath((Join-Path $f.DirectoryName $rel))
    if (-not (Test-Path $resolved)) {
      $brokenLinks += "$($f.FullName.Replace($RepoRoot + '\','')) -> $rel"
    }
  }
}

$brokerStateExists = Test-Path 'C:\PROJECT\Governance\implementation\broker\state'
$brokerTestExists = Test-Path 'C:\PROJECT\broker-test'
$timestampTz = [DateTimeOffset]::Now.ToString('yyyy-MM-ddTHH:mm:ss.fffffffzzz')
$commandExecuted = "powershell -NoProfile -ExecutionPolicy Bypass -File .\reports\evidence\gov-phase-1-final-spec-audit\verify-phase-1-spec-audit.ps1 -Mode $Mode" + $(if (-not [string]::IsNullOrWhiteSpace($ExternalOutputDir)) { " -ExternalOutputDir `"$ExternalOutputDir`"" } else { "" })

$headEqualsOriginMain = ($headSha -eq $originMainSha)
$workingTreeClean = ($statusLines.Count -eq 0)

$postPushOk = $true
if ($Mode -eq 'PostPush') {
  $postPushOk = $headEqualsOriginMain -and $workingTreeClean
}

$allPassed = (
  ($missingSections.Count -eq 0) -and
  ($uniqueReqIds.Count -eq 8) -and
  ($missingReqFields.Count -eq 0) -and
  $parityOk -and
  $mcpTransportVersionOk -and
  $originValidationOk -and
  $testMatrixSequentialOk -and
  ($foundVague.Count -eq 0) -and
  $p1NotAuthorized -and
  $p2OnHold -and
  ($p2ReqIds.Count -eq 8) -and
  ($missingDecs.Count -eq 0) -and
  ($missingAdrs.Count -eq 0) -and
  ($brokenLinks.Count -eq 0) -and
  ($utf8Errors.Count -eq 0) -and
  ($mojibake.Count -eq 0) -and
  ($implSummary.TotalCount -eq 0) -and
  ($implAuditSummary.TotalCount -eq 0) -and
  $brokerStateExists -and
  $brokerTestExists -and
  $postPushOk
)

$exitCode = if ($allPassed) { 0 } else { 1 }

$summaryLines = @(
  "REPOSITORY=thangnx-mc/Governance",
  "BRANCH=$branchName",
  "MODE=$Mode",
  "TIMESTAMP=$timestampTz",
  "COMMAND=$commandExecuted",
  "SCRIPT_SHA256=$scriptSha256",
  "AUDIT_BASELINE_SHA=$AuditBaselineSha",
  "BASELINE_SHA=$BaselineSha",
  "REMEDIATION_C1_SHA=$RemediationC1Sha",
  "REMEDIATION_C2_SHA=$RemediationC2Sha",
  "HEAD_SHA=$headSha",
  "ORIGIN_MAIN=$originMainSha",
  "HEAD_EQUALS_ORIGIN_MAIN=$headEqualsOriginMain",
  "WORKING_TREE_CLEAN=$workingTreeClean",
  "CHECKED_FILES=$($targets.Count)",
  "MISSING_SECTIONS=$($missingSections.Count)",
  "P1_REQ_COUNT=$($uniqueReqIds.Count)",
  "P1_REQ_IDS=$($uniqueReqIds -join ',')",
  "MISSING_REQ_FIELDS=$($missingReqFields.Count)",
  "TRACEABILITY_PARITY_OK=$parityOk",
  "MCP_TRANSPORT_VERSION_OK=$mcpTransportVersionOk",
  "ORIGIN_VALIDATION_OK=$originValidationOk",
  "TEST_MATRIX_SEQUENTIAL_OK=$testMatrixSequentialOk",
  "FOUND_VAGUE_TERMS=$($foundVague.Count)",
  "P1_NOT_AUTHORIZED=$p1NotAuthorized",
  "P2_ON_HOLD=$p2OnHold",
  "P2_REQ_COUNT=$($p2ReqIds.Count)",
  "MISSING_DECS=$($missingDecs.Count)",
  "MISSING_ADRS=$($missingAdrs.Count)",
  "BROKEN_LINKS=$($brokenLinks.Count)",
  "UTF8_ERRORS=$($utf8Errors.Count)",
  "MOJIBAKE=$($mojibake.Count)",
  "COMMITTED_IMPL_CHANGES=$($implSummary.CommittedCount)",
  "COMMITTED_IMPL_CHANGES_FROM_AUDIT_BASE=$($implAuditSummary.CommittedCount)",
  "UNCOMMITTED_IMPL_CHANGES=$($implSummary.UncommittedCount)",
  "IMPL_CHANGES=$($implSummary.TotalCount)",
  "BROKER_STATE_EXISTS=$brokerStateExists",
  "BROKER_TEST_EXISTS=$brokerTestExists",
  "EXIT_CODE=$exitCode",
  "ALL_PASSED=$allPassed"
)

if (-not [string]::IsNullOrWhiteSpace($ExternalOutputDir)) {
  if (-not (Test-Path $ExternalOutputDir)) { New-Item -ItemType Directory -Path $ExternalOutputDir -Force | Out-Null }
  $extJsonPath = Join-Path $ExternalOutputDir 'closure-01-postpush-evidence.json'
  $extLogPath = Join-Path $ExternalOutputDir 'closure-01-postpush-log.txt'
  $payload = [ordered]@{
    repository = 'thangnx-mc/Governance'
    branch = $branchName
    mode = $Mode
    timestampWithTimezone = $timestampTz
    commandExecuted = $commandExecuted
    scriptSha256 = $scriptSha256
    auditBaselineSha = $AuditBaselineSha
    remediationBaselineSha = $BaselineSha
    remediationC1Sha = $RemediationC1Sha
    remediationC2Sha = $RemediationC2Sha
    headSha = $headSha
    originMain = $originMainSha
    headEqualsOriginMain = $headEqualsOriginMain
    workingTreeClean = $workingTreeClean
    checkedFilesCount = $targets.Count
    p1Requirements = $uniqueReqIds
    missingSections = $missingSections
    missingReqFields = $missingReqFields
    traceabilityParityOk = $parityOk
    mcpTransportVersionOk = $mcpTransportVersionOk
    originValidationOk = $originValidationOk
    testMatrixSequentialOk = $testMatrixSequentialOk
    foundVagueTerms = $foundVague
    p1NotAuthorized = $p1NotAuthorized
    p2OnHold = $p2OnHold
    p2RequirementsCount = $p2ReqIds.Count
    missingDecs = $missingDecs
    missingAdrs = $missingAdrs
    brokenLinks = $brokenLinks
    utf8Errors = $utf8Errors
    mojibake = $mojibake
    committedImplChanges = $implSummary.CommittedCount
    committedImplChangesFromAuditBase = $implAuditSummary.CommittedCount
    uncommittedImplChanges = $implSummary.UncommittedCount
    implChangesTotal = $implSummary.TotalCount
    brokerStateExists = $brokerStateExists
    brokerTestExists = $brokerTestExists
    exitCode = $exitCode
    allPassed = $allPassed
    limitations = @(
      'Git cannot cryptographically prove non-modification of gitignored implementation/broker/state/ or out-of-repo C:\PROJECT\broker-test.',
      'This PostPush evidence is stored externally outside the Git repository so no self-referential evidence commit is created.'
    )
  }
  [System.IO.File]::WriteAllText($extJsonPath, ($payload | ConvertTo-Json -Depth 5), $utf8Strict)
  [System.IO.File]::WriteAllLines($extLogPath, $summaryLines, $utf8Strict)
}

$summaryLines | ForEach-Object { Write-Host $_ }
if ($brokenLinks.Count -gt 0) { $brokenLinks | ForEach-Object { Write-Host "BROKEN_LINK: $_" } }
if ($missingReqFields.Count -gt 0) { $missingReqFields | ForEach-Object { Write-Host "MISSING_FIELD: $_" } }

exit $exitCode
