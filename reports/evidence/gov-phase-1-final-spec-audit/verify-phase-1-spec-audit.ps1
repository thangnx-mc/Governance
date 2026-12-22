param(
  [ValidateSet('PreCommit', 'PostPush')]
  [string]$Mode = 'PreCommit'
)

$ErrorActionPreference = 'Stop'
$repoRoot = 'C:\PROJECT\Governance'
Set-Location $repoRoot

$utf8Strict = [System.Text.UTF8Encoding]::new($false, $true)
$evidenceDir = Join-Path $repoRoot 'reports\evidence\gov-phase-1-final-spec-audit'
$evidenceJsonPath = Join-Path $evidenceDir 'phase-1-spec-audit-evidence.json'
$evidenceLogPath = Join-Path $evidenceDir 'phase-1-spec-audit-log.txt'

function Read-StrictUtf8([string]$Path) {
  return [System.IO.File]::ReadAllText($Path, $utf8Strict)
}

$headSha = (git rev-parse HEAD).Trim()
$originMainSha = (git rev-parse origin/main).Trim()
$statusLines = @(git status --short)
$implChanges = @(git status --short -- implementation/)

$p1SpecPath = Join-Path $repoRoot 'docs\planning\phases\PHASE-1-SPEC.md'
$p2SpecPath = Join-Path $repoRoot 'docs\planning\phases\PHASE-2-SPEC.md'
$decLogPath = Join-Path $repoRoot 'docs\decisions\DECISION-LOG.md'
$adrIdxPath = Join-Path $repoRoot 'docs\decisions\ADR-INDEX.md'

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

# 4. Vague wording & authorization / numeric phase checks
$vagueTerms = @('works correctly', 'secure enough', 'fast enough', 'fully integrated')
$foundVague = @($vagueTerms | Where-Object { $p1Text -match [regex]::Escape($_) })
$p1NotAuthorized = ($p1Text -match 'PROPOSED — NOT AUTHORIZED FOR IMPLEMENTATION')
$p2OnHold = ($p2Text -match 'ON HOLD') -and ($p2Text -match 'NOT AUTHORIZED')
$p2ReqIds = @(([regex]'REQ-P2-\d{3}').Matches($p2Text) | ForEach-Object { $_.Value } | Sort-Object -Unique)

# 5. Referenced DEC / ADR existence
$citedDecs = @(([regex]'DEC-\d{3}').Matches($p1Text) | ForEach-Object { $_.Value } | Sort-Object -Unique)
$citedAdrs = @(([regex]'ADR-\d{3}').Matches($p1Text) | ForEach-Object { $_.Value } | Sort-Object -Unique)
$missingDecs = @($citedDecs | Where-Object { $decText -notmatch [regex]::Escape($_) })
$missingAdrs = @($citedAdrs | Where-Object { $adrText -notmatch [regex]::Escape($_) })

# 6. Markdown links & UTF-8 / mojibake across active docs + reports
$targets = @()
$targets += Get-ChildItem -Path (Join-Path $repoRoot 'docs') -Recurse -Filter *.md | Where-Object { $_.FullName -notmatch '\\docs\\archive\\' }
$auditReportPath = Join-Path $repoRoot 'reports\GOV-PHASE-1-FINAL-SPECIFICATION-AUDIT-REPORT.md'
if (Test-Path $auditReportPath) { $targets += Get-Item $auditReportPath }
$p10ReportPath = Join-Path $repoRoot 'reports\p1\GOV-P1-0-FEASIBILITY-REPORT.md'
if (Test-Path $p10ReportPath) { $targets += Get-Item $p10ReportPath }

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
      $brokenLinks += "$($f.FullName.Replace($repoRoot + '\','')) -> $rel"
    }
  }
}

$brokerStateExists = Test-Path 'C:\PROJECT\Governance\implementation\broker\state'
$brokerTestExists = Test-Path 'C:\PROJECT\broker-test'
$scriptSha256 = (Get-FileHash -Path $MyInvocation.MyCommand.Path -Algorithm SHA256).Hash.ToLowerInvariant()

$postPushOk = $true
if ($Mode -eq 'PostPush') {
  $postPushOk = ($headSha -eq $originMainSha) -and ($statusLines.Count -eq 0)
}

$allPassed = (
  ($missingSections.Count -eq 0) -and
  ($uniqueReqIds.Count -eq 8) -and
  ($missingReqFields.Count -eq 0) -and
  $parityOk -and
  ($foundVague.Count -eq 0) -and
  $p1NotAuthorized -and
  $p2OnHold -and
  ($p2ReqIds.Count -eq 8) -and
  ($missingDecs.Count -eq 0) -and
  ($missingAdrs.Count -eq 0) -and
  ($brokenLinks.Count -eq 0) -and
  ($utf8Errors.Count -eq 0) -and
  ($mojibake.Count -eq 0) -and
  ($implChanges.Count -eq 0) -and
  $brokerStateExists -and
  $brokerTestExists -and
  $postPushOk
)

$summaryLines = @(
  "MODE=$Mode",
  "SCRIPT_SHA256=$scriptSha256",
  "HEAD_SHA=$headSha",
  "ORIGIN_MAIN=$originMainSha",
  "WORKING_TREE_CLEAN=$($statusLines.Count -eq 0)",
  "CHECKED_FILES=$($targets.Count)",
  "MISSING_SECTIONS=$($missingSections.Count)",
  "P1_REQ_COUNT=$($uniqueReqIds.Count)",
  "P1_REQ_IDS=$($uniqueReqIds -join ',')",
  "MISSING_REQ_FIELDS=$($missingReqFields.Count)",
  "TRACEABILITY_PARITY_OK=$parityOk",
  "FOUND_VAGUE_TERMS=$($foundVague.Count)",
  "P1_NOT_AUTHORIZED=$p1NotAuthorized",
  "P2_ON_HOLD=$p2OnHold",
  "P2_REQ_COUNT=$($p2ReqIds.Count)",
  "MISSING_DECS=$($missingDecs.Count)",
  "MISSING_ADRS=$($missingAdrs.Count)",
  "BROKEN_LINKS=$($brokenLinks.Count)",
  "UTF8_ERRORS=$($utf8Errors.Count)",
  "MOJIBAKE=$($mojibake.Count)",
  "IMPL_CHANGES=$($implChanges.Count)",
  "BROKER_STATE_EXISTS=$brokerStateExists",
  "BROKER_TEST_EXISTS=$brokerTestExists",
  "ALL_PASSED=$allPassed"
)

if ($Mode -eq 'PreCommit') {
  $payload = [ordered]@{
    mode = $Mode
    timestampUtc = (Get-Date).ToUniversalTime().ToString('o')
    scriptSha256 = $scriptSha256
    headSha = $headSha
    originMain = $originMainSha
    checkedFilesCount = $targets.Count
    p1Requirements = $uniqueReqIds
    missingSections = $missingSections
    missingReqFields = $missingReqFields
    traceabilityParityOk = $parityOk
    foundVagueTerms = $foundVague
    p1NotAuthorized = $p1NotAuthorized
    p2OnHold = $p2OnHold
    p2RequirementsCount = $p2ReqIds.Count
    missingDecs = $missingDecs
    missingAdrs = $missingAdrs
    brokenLinks = $brokenLinks
    utf8Errors = $utf8Errors
    mojibake = $mojibake
    implChangesCount = $implChanges.Count
    brokerStateExists = $brokerStateExists
    brokerTestExists = $brokerTestExists
    allPassed = $allPassed
  }
  [System.IO.File]::WriteAllText($evidenceJsonPath, ($payload | ConvertTo-Json -Depth 5), $utf8Strict)
  [System.IO.File]::WriteAllLines($evidenceLogPath, $summaryLines, $utf8Strict)
}

$summaryLines | ForEach-Object { Write-Host $_ }
if ($brokenLinks.Count -gt 0) { $brokenLinks | ForEach-Object { Write-Host "BROKEN_LINK: $_" } }
if ($missingReqFields.Count -gt 0) { $missingReqFields | ForEach-Object { Write-Host "MISSING_FIELD: $_" } }

if (-not $allPassed) { exit 1 }
exit 0
