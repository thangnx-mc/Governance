// Governance v2 Local Evidence Collector (GOV-P1-2)
// Provides bounded, provenance-tagged, read-only local evidence with strict allowlists and sanitization.

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { sanitizeAuditValue } = require('./core-store');
const {
  isInsideRoot,
  hasForbiddenSegment,
  hasTraversalSegment,
  resolveNearestExistingAncestor,
  isProtectedFileName,
} = require('./project-registry');

const COLLECTOR_NAME = 'governance-local-evidence-collector';
const COLLECTOR_VERSION = '1.0.0';
const EVIDENCE_SCHEMA_VERSION = 1;

const EVIDENCE_STATES = Object.freeze(['PRESENT', 'ABSENT', 'UNKNOWN', 'ERROR', 'STALE']);
const COLLECTABLE_EVIDENCE_STATES = Object.freeze(['PRESENT', 'ABSENT', 'UNKNOWN', 'ERROR']);
const EVIDENCE_CATEGORIES = Object.freeze([
  'runtime_state',
  'service_health',
  'log_tail',
  'build_test_result',
  'process_status',
]);

const MAX_LOG_TAIL_BYTES = 64 * 1024; // 65536 bytes
const MAX_ARTIFACT_BYTES = 64 * 1024;
const MAX_HEALTH_BODY_BYTES = 16 * 1024;
const MAX_PROCESS_SNAPSHOT_BYTES = 32 * 1024;
const MAX_PROCESS_MATCHES = 50;
const MAX_STORED_EVIDENCE_RECORDS = 500;
const DEFAULT_TTL_SECONDS = 300;
const DEFAULT_HTTP_TIMEOUT_MS = 3000;
const MAX_HTTP_TIMEOUT_MS = 5000;

const DEFAULT_AUTHORIZED_PROCESS_ROOTS = Object.freeze(
  [
    path.resolve(__dirname, '../../../../'),
    process.env.LOCALAPPDATA ? path.join(path.resolve(process.env.LOCALAPPDATA), 'Governance') : null,
  ].filter(Boolean)
);

const DEFAULT_PROCESS_ALLOWLIST = Object.freeze({
  broker: Object.freeze({
    targetId: 'broker',
    processName: 'node.exe',
    expectedScriptRelPath: path.join('implementation', 'broker', 'src', 'broker.js'),
    description: 'Governance Broker service',
  }),
  'desktop-host': Object.freeze({
    targetId: 'desktop-host',
    processName: 'GovernanceHost.exe',
    expectedExecutableName: 'GovernanceHost.exe',
    description: 'Governance Desktop Host',
  }),
  'owner-console': Object.freeze({
    targetId: 'owner-console',
    processName: 'node.exe',
    expectedScriptRelPath: path.join('implementation', 'owner-console', 'src', 'server.js'),
    description: 'Owner Console backend',
  }),
  'extension-host': Object.freeze({
    targetId: 'extension-host',
    processName: 'node.exe',
    expectedScriptRelPath: path.join('implementation', 'extension-host', 'src', 'host.js'),
    description: 'Extension Native Messaging Host',
  }),
  'tunnel-client': Object.freeze({
    targetId: 'tunnel-client',
    processName: 'tunnel-client-runtime.exe',
    expectedExecutableName: 'tunnel-client-runtime.exe',
    description: 'OpenAI Secure MCP Tunnel client',
  }),
  'mcp-stdio-server': Object.freeze({
    targetId: 'mcp-stdio-server',
    processName: 'node.exe',
    expectedScriptRelPath: path.join('implementation', 'v2', 'mcp', 'src', 'mcp-stdio-server.js'),
    description: 'Governance MCP stdio server',
  }),
});

class EvidenceCollectorError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'EvidenceCollectorError';
    this.code = code;
    if (details !== null) this.details = details;
  }
}

function sanitizeEvidenceValue(value) {
  const base = sanitizeAuditValue(value);
  if (base === null || base === undefined) return base;
  if (typeof base === 'string') {
    return base
      .replace(/(CONTROL_PLANE_API_KEY\s*[=:]\s*)([^\s"';]+)/gi, '$1[REDACTED]')
      .replace(/(OPENAI_ADMIN_KEY\s*[=:]\s*)([^\s"';]+)/gi, '$1[REDACTED]')
      .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');
  }
  if (Array.isArray(base)) return base.map(sanitizeEvidenceValue);
  if (typeof base === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(base)) {
      if (/dpapi|privateKey|clientSecret|refreshToken|accessToken|ciphertext/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeEvidenceValue(v);
      }
    }
    return out;
  }
  return base;
}

const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function parseStrictIsoUtc(value) {
  if (typeof value !== 'string' || !ISO_UTC_RE.test(value)) {
    return Number.NaN;
  }
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    return Number.NaN;
  }
  if (new Date(ms).toISOString() !== value) {
    return Number.NaN;
  }
  return ms;
}

function computeEvidenceHash(record) {
  const canonicalPayload = JSON.stringify({
    schemaVersion: record.schemaVersion,
    evidenceId: record.evidenceId,
    evidenceType: record.evidenceType,
    collectedState: record.collectedState,
    source: record.source,
    collectionMethod: record.collectionMethod,
    collectedAtUtc: record.collectedAtUtc,
    scope: record.scope,
    target: record.target,
    collector: {
      name: record.collector && record.collector.name,
      version: record.collector && record.collector.version,
    },
    freshness: {
      ttlSeconds: record.freshness && record.freshness.ttlSeconds,
      expiresAtUtc: record.freshness && record.freshness.expiresAtUtc,
    },
    summary: record.summary,
    data: record.data,
    error: record.error,
  });
  return crypto.createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
}

function buildEvidenceRecord({
  evidenceType,
  state,
  source,
  collectionMethod,
  scope,
  target,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  nowMs = Date.now(),
  summary = '',
  data = null,
  error = null,
}) {
  if (!EVIDENCE_CATEGORIES.includes(evidenceType)) {
    throw new EvidenceCollectorError('INVALID_EVIDENCE_TYPE', `Unsupported evidenceType: ${String(evidenceType)}`);
  }
  if (!EVIDENCE_STATES.includes(state)) {
    throw new EvidenceCollectorError('INVALID_EVIDENCE_STATE', `Unsupported evidence state: ${String(state)}`);
  }
  if (state === 'STALE') {
    throw new EvidenceCollectorError(
      'INVALID_INITIAL_EVIDENCE_STATE',
      'STALE is a derived evaluation state and cannot be used as an initial collectedState.'
    );
  }
  const safeTtl = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? Math.floor(ttlSeconds) : DEFAULT_TTL_SECONDS;
  const collectedAtUtc = new Date(nowMs).toISOString();
  const expiresAtUtc = new Date(nowMs + safeTtl * 1000).toISOString();

  const record = {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    evidenceId: `ev_${crypto.randomBytes(12).toString('hex')}`,
    evidenceType,
    state,
    collectedState: state,
    source: sanitizeEvidenceValue(String(source || 'unknown')),
    collectionMethod: String(collectionMethod || 'unknown'),
    collectedAtUtc,
    scope: sanitizeEvidenceValue(String(scope || 'governance')),
    target: sanitizeEvidenceValue(String(target || 'unknown')),
    collector: {
      name: COLLECTOR_NAME,
      version: COLLECTOR_VERSION,
    },
    freshness: {
      ttlSeconds: safeTtl,
      expiresAtUtc,
      isStale: false,
      evaluatedAtUtc: collectedAtUtc,
    },
    summary: sanitizeEvidenceValue(String(summary || '')),
    data: data === null || data === undefined ? null : sanitizeEvidenceValue(data),
    error: error === null || error === undefined ? null : sanitizeEvidenceValue(error),
    integrity: {
      algorithm: 'sha256',
      contentHash: '',
      complete: true,
    },
  };

  record.integrity.contentHash = computeEvidenceHash(record);
  return record;
}

function verifyEvidenceRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { ok: false, code: 'EVIDENCE_MALFORMED', reason: 'Evidence record must be an object.' };
  }
  if (record.schemaVersion !== EVIDENCE_SCHEMA_VERSION) {
    return { ok: false, code: 'EVIDENCE_SCHEMA_UNSUPPORTED', reason: `Unsupported evidence schemaVersion: ${String(record.schemaVersion)}` };
  }
  if (!EVIDENCE_CATEGORIES.includes(record.evidenceType)) {
    return { ok: false, code: 'EVIDENCE_MALFORMED', reason: `Invalid evidenceType: ${String(record.evidenceType)}` };
  }
  if (!EVIDENCE_STATES.includes(record.state) || !COLLECTABLE_EVIDENCE_STATES.includes(record.collectedState)) {
    return { ok: false, code: 'EVIDENCE_MALFORMED', reason: `Invalid evidence state or collectedState.` };
  }
  const collectedMs = parseStrictIsoUtc(record.collectedAtUtc);
  if (typeof record.evidenceId !== 'string' || !record.evidenceId || Number.isNaN(collectedMs)) {
    return { ok: false, code: 'EVIDENCE_MALFORMED', reason: 'Missing or invalid evidenceId / collectedAtUtc.' };
  }
  if (
    !record.collector ||
    typeof record.collector.name !== 'string' ||
    !record.collector.name ||
    typeof record.collector.version !== 'string' ||
    !record.collector.version
  ) {
    return { ok: false, code: 'EVIDENCE_MALFORMED', reason: 'Missing collector provenance metadata.' };
  }
  if (
    !record.freshness ||
    !Number.isInteger(record.freshness.ttlSeconds) ||
    record.freshness.ttlSeconds <= 0 ||
    typeof record.freshness.expiresAtUtc !== 'string'
  ) {
    return { ok: false, code: 'EVIDENCE_FRESHNESS_INCONSISTENT', reason: 'Missing or invalid freshness metadata.' };
  }
  const expiresMs = parseStrictIsoUtc(record.freshness.expiresAtUtc);
  if (Number.isNaN(expiresMs) || expiresMs !== collectedMs + record.freshness.ttlSeconds * 1000) {
    return { ok: false, code: 'EVIDENCE_FRESHNESS_INCONSISTENT', reason: 'Freshness expiresAtUtc is inconsistent with collectedAtUtc and ttlSeconds.' };
  }
  const evalMs = parseStrictIsoUtc(record.freshness.evaluatedAtUtc);
  if (Number.isNaN(evalMs) || evalMs < collectedMs) {
    return { ok: false, code: 'EVIDENCE_FRESHNESS_INCONSISTENT', reason: 'Freshness evaluatedAtUtc is missing, malformed, or earlier than collectedAtUtc.' };
  }
  if (typeof record.freshness.isStale !== 'boolean') {
    return { ok: false, code: 'EVIDENCE_FRESHNESS_INCONSISTENT', reason: 'Freshness isStale must be a boolean.' };
  }

  const shouldBeStale = evalMs > expiresMs;
  if (record.freshness.isStale !== shouldBeStale) {
    return { ok: false, code: 'EVIDENCE_FRESHNESS_INCONSISTENT', reason: `Freshness isStale (${record.freshness.isStale}) contradicts evaluatedAtUtc vs expiresAtUtc.` };
  }

  if (shouldBeStale) {
    if (record.freshness.originalState !== record.collectedState) {
      return { ok: false, code: 'EVIDENCE_FRESHNESS_INCONSISTENT', reason: 'Stale record originalState must equal collectedState.' };
    }
    const expectedEvaluatedState = (record.collectedState === 'PRESENT' || record.collectedState === 'ABSENT')
      ? 'STALE'
      : record.collectedState;
    if (record.state !== expectedEvaluatedState) {
      return { ok: false, code: 'EVIDENCE_STATE_MISMATCH', reason: `Evaluated state '${record.state}' does not match expected '${expectedEvaluatedState}'.` };
    }
  } else {
    if (record.state !== record.collectedState) {
      return { ok: false, code: 'EVIDENCE_STATE_MISMATCH', reason: `Non-stale state '${record.state}' does not match collectedState '${record.collectedState}'.` };
    }
    if (record.freshness.originalState !== undefined && record.freshness.originalState !== record.collectedState) {
      return { ok: false, code: 'EVIDENCE_FRESHNESS_INCONSISTENT', reason: 'Record originalState does not match collectedState.' };
    }
  }

  if (!record.integrity || record.integrity.algorithm !== 'sha256' || record.integrity.complete !== true || typeof record.integrity.contentHash !== 'string') {
    return { ok: false, code: 'EVIDENCE_INCOMPLETE', reason: 'Evidence integrity metadata is missing or incomplete.' };
  }
  const expected = computeEvidenceHash(record);
  if (record.integrity.contentHash !== expected) {
    return { ok: false, code: 'EVIDENCE_INTEGRITY_MISMATCH', reason: 'Evidence contentHash verification failed.' };
  }
  return { ok: true };
}

function evaluateEvidenceFreshness(record, nowMs = Date.now()) {
  const verification = verifyEvidenceRecord(record);
  if (!verification.ok) {
    return {
      ...(record && typeof record === 'object' ? record : {}),
      state: 'ERROR',
      error: {
        code: verification.code,
        message: verification.reason,
      },
      integrity: {
        ...(record && record.integrity && typeof record.integrity === 'object' ? record.integrity : { algorithm: 'sha256' }),
        complete: false,
      },
    };
  }

  const collectedMs = parseStrictIsoUtc(record.collectedAtUtc);
  const expiresMs = collectedMs + record.freshness.ttlSeconds * 1000;
  const expired = nowMs > expiresMs;
  const evaluatedAtUtc = new Date(nowMs).toISOString();

  if (!expired) {
    return {
      ...record,
      freshness: {
        ...record.freshness,
        evaluatedAtUtc,
      },
    };
  }

  // Only PRESENT / ABSENT transition to STALE; collectedState remains immutable so contentHash stays verifiable.
  const nextState = record.collectedState === 'PRESENT' || record.collectedState === 'ABSENT'
    ? 'STALE'
    : record.collectedState;
  return {
    ...record,
    state: nextState,
    freshness: {
      ...record.freshness,
      isStale: true,
      originalState: record.collectedState,
      evaluatedAtUtc,
    },
  };
}

function inspectPathExistence(targetPath, fsOps = fs) {
  const statSync = typeof fsOps.statSync === 'function' ? fsOps.statSync.bind(fsOps) : fs.statSync;
  let anc;
  try {
    anc = resolveNearestExistingAncestor(targetPath, fsOps);
  } catch (err) {
    return {
      status: 'ERROR',
      code: (err && err.code) || 'PATH_INACCESSIBLE',
      message: (err && err.message) || 'Failed to inspect target path.',
    };
  }
  if (anc.remainingSegments.length > 0) {
    let ancStat;
    try {
      ancStat = statSync(anc.realExistingPath);
    } catch (err) {
      return {
        status: 'ERROR',
        code: (err && err.code) || 'PATH_INACCESSIBLE',
        message: (err && err.message) || 'Failed to stat resolved ancestor.',
      };
    }
    if (!ancStat || typeof ancStat.isDirectory !== 'function' || !ancStat.isDirectory()) {
      return {
        status: 'ERROR',
        code: 'ANCESTOR_NOT_DIRECTORY',
        message: `Existing ancestor is not a directory: ${anc.realExistingPath}`,
      };
    }
    return { status: 'ABSENT' };
  }
  return { status: 'PRESENT', realPath: anc.effectiveRealPath };
}

function validateAuthorizedFilePath(filePath, allowedRoots, fsOps = fs) {
  if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) {
    throw new EvidenceCollectorError('INVALID_PATH', 'Target path must be a non-empty string without null bytes.');
  }
  const trimmed = filePath.trim();
  if (hasTraversalSegment(trimmed)) {
    throw new EvidenceCollectorError('PATH_TRAVERSAL_BLOCKED', 'Path traversal segments (..) are not allowed.');
  }
  if (!Array.isArray(allowedRoots) || allowedRoots.length === 0) {
    throw new EvidenceCollectorError('UNAUTHORIZED_SCOPE', 'No authorized roots are configured for this evidence category.');
  }

  const resolvedTarget = path.resolve(trimmed);
  if (isProtectedFileName(path.basename(resolvedTarget))) {
    throw new EvidenceCollectorError('PROHIBITED_PATH', 'Access to protected credential or environment files is prohibited.');
  }

  let targetAnc;
  try {
    targetAnc = resolveNearestExistingAncestor(resolvedTarget, fsOps);
  } catch (err) {
    throw new EvidenceCollectorError(err.code || 'PATH_INACCESSIBLE', err.message);
  }

  let matchedRoot = null;
  for (const rootEntry of allowedRoots) {
    if (typeof rootEntry !== 'string' || !rootEntry.trim()) continue;
    const resolvedRoot = path.resolve(rootEntry.trim());
    let rootAnc;
    try {
      rootAnc = resolveNearestExistingAncestor(resolvedRoot, fsOps);
    } catch {
      continue;
    }
    if (isInsideRoot(rootAnc.effectiveRealPath, targetAnc.effectiveRealPath)) {
      matchedRoot = rootAnc.effectiveRealPath;
      break;
    }
  }

  if (!matchedRoot) {
    // Distinguish symlink escape (lexical inside root, resolved outside) from plain out-of-scope
    const lexicallyInside = allowedRoots.some((r) => isInsideRoot(path.resolve(r), resolvedTarget));
    if (lexicallyInside) {
      throw new EvidenceCollectorError('SYMLINK_ESCAPE_BLOCKED', 'Resolved path escapes authorized evidence root.');
    }
    throw new EvidenceCollectorError('UNAUTHORIZED_SCOPE', `Target path is outside authorized evidence roots: ${resolvedTarget}`);
  }

  const relFromRoot = path.relative(matchedRoot, targetAnc.effectiveRealPath);
  const badSeg = hasForbiddenSegment(relFromRoot);
  if (badSeg) {
    throw new EvidenceCollectorError('PROHIBITED_PATH', `Access denied to protected path segment: ${badSeg}`);
  }

  return {
    resolvedTarget,
    realTarget: targetAnc.effectiveRealPath,
    matchedRoot,
    relativePath: relFromRoot,
  };
}

function defaultHttpGetLoopback(urlString, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    const req = http.get(urlString, { timeout: timeoutMs }, (res) => {
      const chunks = [];
      let total = 0;
      let truncated = false;
      res.on('data', (chunk) => {
        if (total < MAX_HEALTH_BODY_BYTES) {
          const remaining = MAX_HEALTH_BODY_BYTES - total;
          chunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
        } else {
          truncated = true;
        }
        total += chunk.length;
      });
      res.on('end', () => {
        done({
          ok: true,
          statusCode: res.statusCode,
          body: Buffer.concat(chunks).toString('utf8'),
          truncated,
        });
      });
      res.on('error', (err) => {
        done({ ok: false, unavailable: true, code: err.code || 'HTTP_STREAM_ERROR', message: err.message });
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error('HTTP health probe timed out'));
      done({ ok: false, unavailable: true, code: 'PROBE_TIMEOUT', message: `Health probe timed out after ${timeoutMs}ms.` });
    });

    req.on('error', (err) => {
      done({ ok: false, unavailable: true, code: err.code || 'UNREACHABLE', message: err.message });
    });
  });
}

function parseCommandLineTokens(commandLine) {
  const str = String(commandLine || '');
  const tokens = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0) {
    tokens.push(cur);
  }
  return tokens;
}

const NODE_VALUE_FLAGS = new Set([
  '-r', '--require', '-e', '--eval', '-p', '--print', '--import', '--loader',
  '--experimental-loader', '--env-file', '--title', '--max-old-space-size',
  '--inspect', '--inspect-brk', '--conditions', '-C',
]);

function extractNodeScriptArgument(commandLine) {
  const tokens = parseCommandLineTokens(commandLine);
  if (tokens.length < 2) return null;
  let i = 1; // skip executable token
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok === '--') {
      return tokens[i + 1] || null;
    }
    if (tok.startsWith('-')) {
      if (!tok.includes('=') && NODE_VALUE_FLAGS.has(tok)) {
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    return tok;
  }
  return null;
}

function defaultQueryWindowsProcesses(allowlistEntry) {
  if (process.platform !== 'win32') {
    return { ok: false, unavailable: true, code: 'PLATFORM_UNSUPPORTED', message: 'Process CIM inspection is only supported on win32.' };
  }
  const safeName = String(allowlistEntry.processName || '').replace(/'/g, "''");
  const scriptBase = allowlistEntry.expectedScriptRelPath
    ? path.basename(allowlistEntry.expectedScriptRelPath).toLowerCase().replace(/'/g, "''")
    : '';
  const exeBase = allowlistEntry.expectedExecutableName
    ? allowlistEntry.expectedExecutableName.toLowerCase().replace(/'/g, "''")
    : '';

  // Filter identity in PowerShell BEFORE applying MAX_PROCESS_MATCHES so unrelated node.exe
  // processes cannot crowd out valid Governance targets, while tracking incomplete identities.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$procs = @(Get-CimInstance Win32_Process -Filter "Name='${safeName}'" | Select-Object ProcessId, Name, ExecutablePath, CommandLine, CreationDate)`,
    '$incomplete = 0',
    '$candidates = New-Object System.Collections.ArrayList',
    `$scriptBase = '${scriptBase}'`,
    `$exeBase = '${exeBase}'`,
    'foreach ($p in $procs) {',
    '  $exe = if ($p.ExecutablePath) { [string]$p.ExecutablePath } else { $null }',
    '  $cmd = if ($p.CommandLine) { [string]$p.CommandLine } else { $null }',
    '  if (-not $exe -or ($scriptBase -and -not $cmd)) { $incomplete++; continue }',
    '  if ($scriptBase -and ($cmd.ToLowerInvariant().IndexOf($scriptBase) -lt 0)) { continue }',
    '  if ($exeBase -and ($exe.ToLowerInvariant().IndexOf($exeBase) -lt 0)) { continue }',
    '  [void]$candidates.Add([ordered]@{',
    '    pid = [int]$p.ProcessId',
    '    processName = [string]$p.Name',
    '    executablePath = $exe',
    '    commandLine = $cmd',
    '    startedAtUtc = if ($p.CreationDate) { $p.CreationDate.ToUniversalTime().ToString("o") } else { $null }',
    '  })',
    '}',
    `$truncated = $candidates.Count -gt ${MAX_PROCESS_MATCHES}`,
    `$selected = @($candidates | Select-Object -First ${MAX_PROCESS_MATCHES})`,
    '[ordered]@{ complete = (-not $truncated); incompleteIdentityCount = $incomplete; processes = $selected } | ConvertTo-Json -Depth 4 -Compress',
  ].join('; ');

  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });

  if (res.error) {
    return { ok: false, unavailable: true, code: res.error.code || 'QUERY_FAILED', message: res.error.message };
  }
  if (res.status !== 0) {
    return { ok: false, unavailable: true, code: 'QUERY_FAILED', message: (res.stderr || 'Process query failed').trim() };
  }
  const raw = (res.stdout || '').trim();
  if (!raw) {
    return { ok: false, malformed: true, code: 'PROCESS_QUERY_EMPTY', message: 'Process query returned empty output.' };
  }
  try {
    const parsed = JSON.parse(raw);
    const procs = Array.isArray(parsed.processes) ? parsed.processes : (parsed.processes ? [parsed.processes] : []);
    return {
      ok: true,
      complete: parsed.complete !== false,
      incompleteIdentityCount: Number.isInteger(parsed.incompleteIdentityCount) ? parsed.incompleteIdentityCount : 0,
      processes: procs,
    };
  } catch {
    return { ok: false, malformed: true, code: 'PROCESS_QUERY_MALFORMED', message: 'Process query returned malformed JSON.' };
  }
}

function createEvidenceCollector(coreStore, options = {}) {
  const nowMsFn = typeof options.nowMsFn === 'function' ? options.nowMsFn : () => Date.now();
  const fsOps = options.fsOps || fs;
  const httpGetFn = typeof options.httpGetFn === 'function' ? options.httpGetFn : defaultHttpGetLoopback;
  const queryProcessesFn = typeof options.queryProcessesFn === 'function' ? options.queryProcessesFn : defaultQueryWindowsProcesses;

  const allowedLogRoots = Array.isArray(options.allowedLogRoots) && options.allowedLogRoots.length > 0
    ? options.allowedLogRoots
    : [path.join(coreStore.paths.dataDir, 'logs')];

  const allowedArtifactRoots = Array.isArray(options.allowedArtifactRoots) && options.allowedArtifactRoots.length > 0
    ? options.allowedArtifactRoots
    : [path.join(coreStore.paths.dataDir, 'artifacts')];

  const processAllowlist = options.processAllowlist && typeof options.processAllowlist === 'object'
    ? options.processAllowlist
    : DEFAULT_PROCESS_ALLOWLIST;

  const authorizedProcessRoots = Array.isArray(options.authorizedProcessRoots) && options.authorizedProcessRoots.length > 0
    ? options.authorizedProcessRoots.map((r) => path.resolve(r))
    : [...DEFAULT_AUTHORIZED_PROCESS_ROOTS];

  function persistEvidence(record) {
    const verification = verifyEvidenceRecord(record);
    if (!verification.ok) {
      throw new EvidenceCollectorError(verification.code, verification.reason);
    }
    return coreStore.withLock(() => {
      const col = coreStore.readCollection('evidence');
      col.records.push(record);
      if (col.records.length > MAX_STORED_EVIDENCE_RECORDS) {
        col.records = col.records.slice(col.records.length - MAX_STORED_EVIDENCE_RECORDS);
      }
      coreStore.writeCollection('evidence', col);
      coreStore.appendAudit('evidence_collected', {
        evidenceId: record.evidenceId,
        evidenceType: record.evidenceType,
        state: record.state,
        scope: record.scope,
        target: record.target,
      });
      return record;
    });
  }

  function listEvidence({ evidenceType, scope, target, nowMs } = {}) {
    const evalMs = typeof nowMs === 'number' ? nowMs : nowMsFn();
    const col = coreStore.readCollection('evidence');
    return col.records
      .map((rec) => evaluateEvidenceFreshness(rec, evalMs))
      .filter((rec) => {
        if (evidenceType && rec.evidenceType !== evidenceType) return false;
        if (scope && rec.scope !== scope) return false;
        if (target && rec.target !== target) return false;
        return true;
      });
  }

  function collectRuntimeState({ scope = 'governance-v2', ttlSeconds = DEFAULT_TTL_SECONDS, persist = false } = {}) {
    const nowMs = nowMsFn();
    const metaCheck = inspectPathExistence(coreStore.paths.meta, fsOps);
    const ownerPolicyCheck = inspectPathExistence(coreStore.paths.ownerPolicy, fsOps);
    let record;

    if (metaCheck.status === 'ERROR') {
      record = buildEvidenceRecord({
        evidenceType: 'runtime_state',
        state: 'ERROR',
        source: coreStore.paths.dataDir,
        collectionMethod: 'core_store_integrity_check',
        scope,
        target: 'v2-core-store',
        ttlSeconds,
        nowMs,
        summary: `Governance v2 store metadata inspection failed: ${metaCheck.code}`,
        error: { code: metaCheck.code, message: metaCheck.message },
      });
    } else if (ownerPolicyCheck.status === 'ERROR') {
      record = buildEvidenceRecord({
        evidenceType: 'runtime_state',
        state: 'ERROR',
        source: coreStore.paths.dataDir,
        collectionMethod: 'core_store_integrity_check',
        scope,
        target: 'v2-core-store',
        ttlSeconds,
        nowMs,
        summary: `Governance v2 owner-policy inspection failed: ${ownerPolicyCheck.code}`,
        error: { code: ownerPolicyCheck.code, message: ownerPolicyCheck.message },
      });
    } else if (metaCheck.status === 'ABSENT') {
      record = buildEvidenceRecord({
        evidenceType: 'runtime_state',
        state: 'ABSENT',
        source: coreStore.paths.dataDir,
        collectionMethod: 'core_store_integrity_check',
        scope,
        target: 'v2-core-store',
        ttlSeconds,
        nowMs,
        summary: 'Governance v2 store has not been initialized.',
        data: { initialized: false, ownerPolicyPresent: ownerPolicyCheck.status === 'PRESENT' },
      });
    } else {
      try {
        const integrity = coreStore.checkIntegrity();
        record = buildEvidenceRecord({
          evidenceType: 'runtime_state',
          state: 'PRESENT',
          source: coreStore.paths.dataDir,
          collectionMethod: 'core_store_integrity_check',
          scope,
          target: 'v2-core-store',
          ttlSeconds,
          nowMs,
          summary: `Governance v2 store initialized (schemaVersion=${integrity.schemaVersion}).`,
          data: {
            initialized: true,
            schemaVersion: integrity.schemaVersion,
            counts: integrity.counts,
            ownerPolicyPresent: ownerPolicyCheck.status === 'PRESENT',
          },
        });
      } catch (err) {
        record = buildEvidenceRecord({
          evidenceType: 'runtime_state',
          state: 'ERROR',
          source: coreStore.paths.dataDir,
          collectionMethod: 'core_store_integrity_check',
          scope,
          target: 'v2-core-store',
          ttlSeconds,
          nowMs,
          summary: `Governance v2 store integrity error: ${err.code || 'STORE_ERROR'}`,
          error: { code: err.code || 'STORE_ERROR', message: err.message },
        });
      }
    }

    return persist ? persistEvidence(record) : record;
  }

  async function collectServiceHealth({
    target = 'local-service',
    url,
    timeoutMs = DEFAULT_HTTP_TIMEOUT_MS,
    scope = 'governance-services',
    ttlSeconds = DEFAULT_TTL_SECONDS,
    persist = false,
  } = {}) {
    let parsedUrl;
    try {
      parsedUrl = new URL(String(url || ''));
    } catch {
      throw new EvidenceCollectorError('INVALID_URL', 'Service health URL must be a valid HTTP loopback URL.');
    }
    if (parsedUrl.protocol !== 'http:' || (parsedUrl.hostname !== '127.0.0.1' && parsedUrl.hostname !== 'localhost')) {
      throw new EvidenceCollectorError('UNAUTHORIZED_SCOPE', `Service health probe is restricted to loopback HTTP URLs (got ${parsedUrl.origin}).`);
    }

    const boundedTimeout = Math.min(Math.max(100, Number(timeoutMs) || DEFAULT_HTTP_TIMEOUT_MS), MAX_HTTP_TIMEOUT_MS);
    const nowMs = nowMsFn();
    const res = await httpGetFn(parsedUrl.toString(), boundedTimeout);

    let record;
    if (!res || res.unavailable) {
      record = buildEvidenceRecord({
        evidenceType: 'service_health',
        state: 'UNKNOWN',
        source: parsedUrl.origin + parsedUrl.pathname,
        collectionMethod: 'loopback_http_get',
        scope,
        target,
        ttlSeconds,
        nowMs,
        summary: `Service health unreachable or timed out (${(res && res.code) || 'UNAVAILABLE'}).`,
        error: {
          code: (res && res.code) || 'UNAVAILABLE',
          message: (res && res.message) || 'Loopback endpoint unreachable.',
        },
      });
    } else if (res.statusCode !== 200) {
      record = buildEvidenceRecord({
        evidenceType: 'service_health',
        state: 'ERROR',
        source: parsedUrl.origin + parsedUrl.pathname,
        collectionMethod: 'loopback_http_get',
        scope,
        target,
        ttlSeconds,
        nowMs,
        summary: `Service health returned HTTP ${String(res.statusCode)}.`,
        error: { code: 'HTTP_NON_200', statusCode: res.statusCode },
      });
    } else {
      let parsedBody;
      try {
        parsedBody = JSON.parse(res.body || '{}');
      } catch {
        parsedBody = null;
      }
      if (!parsedBody || typeof parsedBody !== 'object') {
        record = buildEvidenceRecord({
          evidenceType: 'service_health',
          state: 'ERROR',
          source: parsedUrl.origin + parsedUrl.pathname,
          collectionMethod: 'loopback_http_get',
          scope,
          target,
          ttlSeconds,
          nowMs,
          summary: 'Service health returned malformed JSON.',
          error: { code: 'MALFORMED_HEALTH_RESPONSE', message: 'Expected JSON object from health endpoint.' },
        });
      } else {
        record = buildEvidenceRecord({
          evidenceType: 'service_health',
          state: 'PRESENT',
          source: parsedUrl.origin + parsedUrl.pathname,
          collectionMethod: 'loopback_http_get',
          scope,
          target,
          ttlSeconds,
          nowMs,
          summary: `Service health HTTP 200 OK.`,
          data: {
            statusCode: res.statusCode,
            payload: parsedBody,
            truncated: Boolean(res.truncated),
          },
        });
      }
    }

    return persist ? persistEvidence(record) : record;
  }

  function collectLogTail({
    logPath,
    maxBytes = MAX_LOG_TAIL_BYTES,
    scope = 'governance-logs',
    ttlSeconds = DEFAULT_TTL_SECONDS,
    persist = false,
  } = {}) {
    const validated = validateAuthorizedFilePath(logPath, allowedLogRoots, fsOps);
    const boundedMax = Math.min(Math.max(1, Number(maxBytes) || MAX_LOG_TAIL_BYTES), MAX_LOG_TAIL_BYTES);
    const nowMs = nowMsFn();
    const existence = inspectPathExistence(validated.realTarget, fsOps);

    let record;
    if (existence.status === 'ABSENT') {
      record = buildEvidenceRecord({
        evidenceType: 'log_tail',
        state: 'ABSENT',
        source: validated.realTarget,
        collectionMethod: 'bounded_file_tail',
        scope,
        target: path.basename(validated.realTarget),
        ttlSeconds,
        nowMs,
        summary: 'Log file does not exist.',
        data: { exists: false, maxBytes: boundedMax },
      });
    } else if (existence.status === 'ERROR') {
      record = buildEvidenceRecord({
        evidenceType: 'log_tail',
        state: 'ERROR',
        source: validated.realTarget,
        collectionMethod: 'bounded_file_tail',
        scope,
        target: path.basename(validated.realTarget),
        ttlSeconds,
        nowMs,
        summary: `Failed to inspect log file: ${existence.code}`,
        error: { code: existence.code, message: existence.message },
      });
    } else {
      let fd = null;
      try {
        const stat = fsOps.statSync(validated.realTarget);
        if (!stat.isFile()) {
          throw new EvidenceCollectorError('INVALID_LOG_TARGET', 'Log target must be a regular file.');
        }
        const totalFileBytes = stat.size;
        const readLen = Math.min(totalFileBytes, boundedMax);
        const startOffset = Math.max(0, totalFileBytes - readLen);
        const buf = Buffer.alloc(readLen);
        if (readLen > 0) {
          fd = fsOps.openSync(validated.realTarget, 'r');
          fsOps.readSync(fd, buf, 0, readLen, startOffset);
          fsOps.closeSync(fd);
          fd = null;
        }
        const rawTail = buf.toString('utf8');
        const sanitizedTail = sanitizeEvidenceValue(rawTail);
        record = buildEvidenceRecord({
          evidenceType: 'log_tail',
          state: 'PRESENT',
          source: validated.realTarget,
          collectionMethod: 'bounded_file_tail',
          scope,
          target: path.basename(validated.realTarget),
          ttlSeconds,
          nowMs,
          summary: `Read ${readLen} of ${totalFileBytes} bytes (truncated=${totalFileBytes > boundedMax}).`,
          data: {
            byteLength: readLen,
            totalFileBytes,
            maxBytes: boundedMax,
            truncated: totalFileBytes > boundedMax,
            tail: sanitizedTail,
          },
        });
      } catch (err) {
        if (fd !== null) {
          try { fsOps.closeSync(fd); } catch {}
        }
        record = buildEvidenceRecord({
          evidenceType: 'log_tail',
          state: 'ERROR',
          source: validated.realTarget,
          collectionMethod: 'bounded_file_tail',
          scope,
          target: path.basename(validated.realTarget),
          ttlSeconds,
          nowMs,
          summary: `Failed to read log file: ${err.code || 'READ_ERROR'}`,
          error: { code: err.code || 'READ_ERROR', message: err.message },
        });
      }
    }

    return persist ? persistEvidence(record) : record;
  }

  function collectBuildTestResult({
    artifactPath,
    scope = 'governance-verification',
    ttlSeconds = DEFAULT_TTL_SECONDS,
    persist = false,
  } = {}) {
    const validated = validateAuthorizedFilePath(artifactPath, allowedArtifactRoots, fsOps);
    const nowMs = nowMsFn();
    const existence = inspectPathExistence(validated.realTarget, fsOps);

    let record;
    if (existence.status === 'ABSENT') {
      record = buildEvidenceRecord({
        evidenceType: 'build_test_result',
        state: 'ABSENT',
        source: validated.realTarget,
        collectionMethod: 'verification_artifact_read',
        scope,
        target: path.basename(validated.realTarget),
        ttlSeconds,
        nowMs,
        summary: 'Build/test result artifact does not exist.',
        data: { exists: false },
      });
    } else if (existence.status === 'ERROR') {
      record = buildEvidenceRecord({
        evidenceType: 'build_test_result',
        state: 'ERROR',
        source: validated.realTarget,
        collectionMethod: 'verification_artifact_read',
        scope,
        target: path.basename(validated.realTarget),
        ttlSeconds,
        nowMs,
        summary: `Failed to inspect build/test artifact: ${existence.code}`,
        error: { code: existence.code, message: existence.message },
      });
    } else {
      try {
        const stat = fsOps.statSync(validated.realTarget);
        if (!stat.isFile()) {
          throw new EvidenceCollectorError('INVALID_ARTIFACT', 'Build/test artifact must be a regular file.');
        }
        if (stat.size > MAX_ARTIFACT_BYTES) {
          throw new EvidenceCollectorError('ARTIFACT_TOO_LARGE', `Artifact exceeds ${MAX_ARTIFACT_BYTES} bytes.`);
        }
        const raw = fsOps.readFileSync(validated.realTarget, 'utf8');
        const parsed = JSON.parse(raw);
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          Array.isArray(parsed) ||
          typeof parsed.command !== 'string' ||
          !parsed.command.trim() ||
          typeof parsed.executedAtUtc !== 'string' ||
          Number.isNaN(Date.parse(parsed.executedAtUtc)) ||
          !Number.isInteger(parsed.exitCode)
        ) {
          throw new EvidenceCollectorError('ARTIFACT_INCOMPLETE', 'Build/test artifact missing required command, executedAtUtc, or integer exitCode.');
        }
        record = buildEvidenceRecord({
          evidenceType: 'build_test_result',
          state: 'PRESENT',
          source: validated.realTarget,
          collectionMethod: 'verification_artifact_read',
          scope,
          target: path.basename(validated.realTarget),
          ttlSeconds,
          nowMs,
          summary: `Command '${parsed.command.trim()}' exited with ${parsed.exitCode}.`,
          data: {
            command: parsed.command.trim(),
            source: typeof parsed.source === 'string' && parsed.source.trim() ? parsed.source.trim() : validated.realTarget,
            executedAtUtc: parsed.executedAtUtc,
            exitCode: parsed.exitCode,
            counts: parsed.counts && typeof parsed.counts === 'object' ? parsed.counts : null,
            summary: typeof parsed.summary === 'string' ? parsed.summary : null,
          },
        });
      } catch (err) {
        record = buildEvidenceRecord({
          evidenceType: 'build_test_result',
          state: 'ERROR',
          source: validated.realTarget,
          collectionMethod: 'verification_artifact_read',
          scope,
          target: path.basename(validated.realTarget),
          ttlSeconds,
          nowMs,
          summary: `Invalid or unreadable build/test artifact: ${err.code || 'ARTIFACT_ERROR'}`,
          error: { code: err.code || 'ARTIFACT_ERROR', message: err.message },
        });
      }
    }

    return persist ? persistEvidence(record) : record;
  }

  function collectProcessStatus({
    targetId,
    scope = 'governance-processes',
    ttlSeconds = DEFAULT_TTL_SECONDS,
    persist = false,
  } = {}) {
    if (typeof targetId !== 'string' || !Object.prototype.hasOwnProperty.call(processAllowlist, targetId)) {
      throw new EvidenceCollectorError(
        'PROCESS_TARGET_NOT_ALLOWLISTED',
        `Process target '${String(targetId)}' is not in the Governance process allowlist.`
      );
    }

    const allowlistEntry = processAllowlist[targetId];
    const nowMs = nowMsFn();
    const qRes = queryProcessesFn(allowlistEntry);

    let record;
    if (!qRes || qRes.unavailable) {
      record = buildEvidenceRecord({
        evidenceType: 'process_status',
        state: 'UNKNOWN',
        source: `win32-cim:${allowlistEntry.processName}`,
        collectionMethod: 'allowlisted_process_inspection',
        scope,
        target: targetId,
        ttlSeconds,
        nowMs,
        summary: `Process inspection unavailable for '${targetId}'.`,
        error: {
          code: (qRes && qRes.code) || 'PROCESS_INSPECTION_UNAVAILABLE',
          message: (qRes && qRes.message) || 'Process inspection could not be completed.',
        },
      });
    } else if (qRes.malformed || !Array.isArray(qRes.processes)) {
      record = buildEvidenceRecord({
        evidenceType: 'process_status',
        state: 'ERROR',
        source: `win32-cim:${allowlistEntry.processName}`,
        collectionMethod: 'allowlisted_process_inspection',
        scope,
        target: targetId,
        ttlSeconds,
        nowMs,
        summary: `Malformed process inspection output for '${targetId}'.`,
        error: {
          code: (qRes && qRes.code) || 'PROCESS_QUERY_MALFORMED',
          message: (qRes && qRes.message) || 'Malformed process query output.',
        },
      });
    } else {
      const matched = [];
      let unverifiableCount = Number.isInteger(qRes.incompleteIdentityCount) ? qRes.incompleteIdentityCount : 0;

      for (const proc of qRes.processes) {
        if (!proc || typeof proc !== 'object') {
          unverifiableCount += 1;
          continue;
        }
        const nameMatch = String(proc.processName || '').toLowerCase() === String(allowlistEntry.processName || '').toLowerCase();
        if (!nameMatch) continue;

        if (typeof proc.executablePath !== 'string' || !proc.executablePath.trim()) {
          unverifiableCount += 1;
          continue;
        }
        const exeResolved = path.resolve(proc.executablePath.trim());

        if (allowlistEntry.expectedScriptRelPath) {
          if (typeof proc.commandLine !== 'string' || !proc.commandLine.trim()) {
            unverifiableCount += 1;
            continue;
          }
          if (path.basename(exeResolved).toLowerCase() !== 'node.exe') {
            continue;
          }
          const scriptArg = extractNodeScriptArgument(proc.commandLine);
          if (!scriptArg || !path.isAbsolute(scriptArg)) {
            continue;
          }
          const scriptResolved = path.resolve(scriptArg);
          const inAuthorizedRoot = authorizedProcessRoots.some((rootDir) => isInsideRoot(rootDir, scriptResolved));
          if (!inAuthorizedRoot) {
            continue;
          }
          const expectedSuffix = `${path.sep}${allowlistEntry.expectedScriptRelPath.toLowerCase()}`;
          if (!scriptResolved.toLowerCase().endsWith(expectedSuffix)) {
            continue;
          }
        } else if (allowlistEntry.expectedExecutableName) {
          if (path.basename(exeResolved).toLowerCase() !== allowlistEntry.expectedExecutableName.toLowerCase()) {
            continue;
          }
          const inAuthorizedRoot = authorizedProcessRoots.some((rootDir) => isInsideRoot(rootDir, exeResolved));
          if (!inAuthorizedRoot) {
            continue;
          }
        } else {
          continue;
        }

        matched.push({
          pid: Number.isInteger(proc.pid) ? proc.pid : null,
          processName: String(proc.processName),
          executablePath: exeResolved,
          startedAtUtc: proc.startedAtUtc ? String(proc.startedAtUtc) : null,
          matchedTargetId: targetId,
        });
        if (matched.length >= MAX_PROCESS_MATCHES) break;
      }

      // Enforce bounded snapshot size
      const boundedMatches = [];
      let usedBytes = 2;
      let truncated = false;
      for (const m of matched) {
        const itemBytes = Buffer.byteLength(JSON.stringify(m), 'utf8') + 1;
        if (usedBytes + itemBytes > MAX_PROCESS_SNAPSHOT_BYTES) {
          truncated = true;
          break;
        }
        boundedMatches.push(m);
        usedBytes += itemBytes;
      }

      if (boundedMatches.length === 0) {
        if (qRes.complete === false) {
          record = buildEvidenceRecord({
            evidenceType: 'process_status',
            state: 'UNKNOWN',
            source: `win32-cim:${allowlistEntry.processName}`,
            collectionMethod: 'allowlisted_process_inspection',
            scope,
            target: targetId,
            ttlSeconds,
            nowMs,
            summary: `Process query for '${targetId}' was incomplete; absence cannot be established.`,
            error: {
              code: 'PROCESS_QUERY_INCOMPLETE',
              message: 'Process query did not establish completeness.',
            },
          });
        } else if (unverifiableCount > 0) {
          record = buildEvidenceRecord({
            evidenceType: 'process_status',
            state: 'UNKNOWN',
            source: `win32-cim:${allowlistEntry.processName}`,
            collectionMethod: 'allowlisted_process_inspection',
            scope,
            target: targetId,
            ttlSeconds,
            nowMs,
            summary: `Process identity incomplete for ${unverifiableCount} candidate(s) matching '${allowlistEntry.processName}'.`,
            error: {
              code: 'PROCESS_IDENTITY_INCOMPLETE',
              message: 'One or more candidate processes lacked ExecutablePath or CommandLine.',
            },
          });
        } else {
          record = buildEvidenceRecord({
            evidenceType: 'process_status',
            state: 'ABSENT',
            source: `win32-cim:${allowlistEntry.processName}`,
            collectionMethod: 'allowlisted_process_inspection',
            scope,
            target: targetId,
            ttlSeconds,
            nowMs,
            summary: `No matching allowlisted process observed for '${targetId}'.`,
            data: { matchCount: 0, processes: [], truncated: false },
          });
        }
      } else {
        record = buildEvidenceRecord({
          evidenceType: 'process_status',
          state: 'PRESENT',
          source: `win32-cim:${allowlistEntry.processName}`,
          collectionMethod: 'allowlisted_process_inspection',
          scope,
          target: targetId,
          ttlSeconds,
          nowMs,
          summary: `Observed ${boundedMatches.length} allowlisted process(es) for '${targetId}'.`,
          data: { matchCount: boundedMatches.length, processes: boundedMatches, truncated },
        });
      }
    }

    return persist ? persistEvidence(record) : record;
  }

  return {
    collectRuntimeState,
    collectServiceHealth,
    collectLogTail,
    collectBuildTestResult,
    collectProcessStatus,
    persistEvidence,
    listEvidence,
  };
}

module.exports = {
  COLLECTOR_NAME,
  COLLECTOR_VERSION,
  EVIDENCE_SCHEMA_VERSION,
  EVIDENCE_STATES,
  COLLECTABLE_EVIDENCE_STATES,
  EVIDENCE_CATEGORIES,
  MAX_LOG_TAIL_BYTES,
  MAX_ARTIFACT_BYTES,
  MAX_HEALTH_BODY_BYTES,
  MAX_PROCESS_SNAPSHOT_BYTES,
  MAX_PROCESS_MATCHES,
  MAX_STORED_EVIDENCE_RECORDS,
  DEFAULT_TTL_SECONDS,
  DEFAULT_HTTP_TIMEOUT_MS,
  DEFAULT_AUTHORIZED_PROCESS_ROOTS,
  DEFAULT_PROCESS_ALLOWLIST,
  EvidenceCollectorError,
  parseStrictIsoUtc,
  sanitizeEvidenceValue,
  computeEvidenceHash,
  buildEvidenceRecord,
  verifyEvidenceRecord,
  evaluateEvidenceFreshness,
  inspectPathExistence,
  parseCommandLineTokens,
  extractNodeScriptArgument,
  validateAuthorizedFilePath,
  createEvidenceCollector,
};
