'use strict';

const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const READONLY_TOOLS = new Set([
  'list_apps',
  'list_windows',
  'get_window_state',
  'verify_state',
  'get_screen_size',
  'get_cursor_position',
  'get_accessibility_tree',
  'debug_window_info',
  'check_permissions',
  'health_report',
  'get_config',
  'get_guide',
  'start_session',
  'get_session',
  'list_sessions',
  'end_session',
  'get_agent_cursor_state'
]);

const RESTRICTED_INTERACTION_TOOLS = new Set([
  ...READONLY_TOOLS,
  'set_agent_cursor_enabled',
  'click',
  'double_click',
  'right_click',
  'type_text',
  'press_key',
  'set_value',
  'scroll',
  'bring_to_front',
  'run_steps'
]);

// Note: get_accessibility_tree is intentionally excluded because in cua-driver 0.76.7
// it is deprecated and desktop-wide (no pid/window_id parameters).
const BACKGROUND_ONLY_TOOLS = new Set([
  'list_apps',
  'list_windows',
  'get_window_state',
  'verify_state',
  'get_screen_size',
  'get_cursor_position',
  'debug_window_info',
  'check_permissions',
  'health_report',
  'get_config',
  'get_guide',
  'start_session',
  'get_session',
  'list_sessions',
  'end_session',
  'get_agent_cursor_state',
  'click',
  'double_click',
  'right_click',
  'type_text',
  'press_key',
  'set_value',
  'scroll',
  'run_steps'
]);

const FOREGROUND_ACTIVATION_TOOLS = new Set([
  'bring_to_front',
  'set_window_frame',
  'invoke_menu'
]);

const WINDOW_TARGETED_TOOLS = new Set([
  'get_window_state',
  'verify_state',
  'debug_window_info',
  'click',
  'double_click',
  'right_click',
  'type_text',
  'press_key',
  'set_value',
  'scroll',
  'bring_to_front',
  'run_steps'
]);

const MUTATING_INTERACTION_TOOLS = new Set([
  'click',
  'double_click',
  'right_click',
  'type_text',
  'press_key',
  'set_value',
  'scroll',
  'run_steps',
  'bring_to_front',
  'set_window_frame',
  'invoke_menu'
]);

const ALLOWED_BACKGROUND_NOTIFICATIONS = new Set([
  'notifications/initialized',
  'notifications/cancelled'
]);

const PROTECTED_APPROVAL_LABELS = [
  'Approve Selected',
  'Reject Selected'
];

const RESULT_CLASSIFICATIONS = Object.freeze({
  COMMAND_ACCEPTED: 'COMMAND_ACCEPTED',
  CONFIRMED: 'CONFIRMED',
  UNVERIFIABLE: 'UNVERIFIABLE',
  SUSPECTED_NOOP: 'SUSPECTED_NOOP',
  REFUSED: 'REFUSED',
  OUTCOME_UNKNOWN: 'OUTCOME_UNKNOWN',
  ERROR: 'ERROR'
});

const AUDIT_DEGRADED_STATES = Object.freeze({
  PERSISTED: 'AUDIT_DEGRADED_PERSISTED',
  PERSISTENCE_UNAVAILABLE: 'AUDIT_DEGRADED_PERSISTENCE_UNAVAILABLE'
});

const RECOVERY_STATUSES = Object.freeze({
  RECOVERED: 'RECOVERED',
  NO_INCIDENT_PRESENT: 'NO_INCIDENT_PRESENT',
  RECOVERY_BLOCKED: 'RECOVERY_BLOCKED'
});

const MAX_EXPIRED_TRACKING = 256;
const MAX_UNKNOWN_UPSTREAM_RESPONSES = 3;
const MAX_CORRUPT_MARKER_BYTES = 64 * 1024;

function getIncidentFilePath(auditLog) {
  if (!auditLog || typeof auditLog !== 'string' || !auditLog.trim() || auditLog.includes('\0')) {
    return null;
  }
  return `${auditLog}.degraded.json`;
}

function normalizeProcessName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\.exe$/i, '');
}

function canonicalizeWindowsPath(p) {
  if (!p || typeof p !== 'string') return '';
  try {
    return fs.realpathSync.native(p).toLowerCase();
  } catch {
    return path.resolve(p).toLowerCase();
  }
}

function isPathInsideDir(targetPath, allowedDir) {
  if (!targetPath || !allowedDir) return false;
  const resolvedTarget = path.resolve(targetPath);
  const resolvedBase = path.resolve(allowedDir);
  const rel = path.relative(resolvedBase, resolvedTarget);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function snapshotFileEvidence(filePath, fsOps = fs) {
  if (!filePath || typeof filePath !== 'string') return { exists: false, size: 0, mtimeMs: 0, sha256: null };
  try {
    const st = fsOps.statSync(filePath);
    if (!st || !st.isFile || !st.isFile()) {
      return { exists: false, size: 0, mtimeMs: 0, sha256: null };
    }
    const buf = fsOps.readFileSync(filePath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    return { exists: true, size: st.size, mtimeMs: st.mtimeMs, sha256 };
  } catch {
    return { exists: false, size: 0, mtimeMs: 0, sha256: null };
  }
}

function findUnresolvedAuditPreExecs(auditLog, auditFs = fs) {
  if (!auditLog || typeof auditLog !== 'string' || !auditLog.trim() || auditLog.includes('\0')) {
    return { ok: true, unresolvedIds: [] };
  }
  try {
    if (!auditFs.existsSync || !auditFs.existsSync(auditLog)) {
      return { ok: true, unresolvedIds: [] };
    }
    const raw = auditFs.readFileSync(auditLog, 'utf8');
    const preIds = new Set();
    const resolvedIds = new Set();
    const lines = String(raw || '').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let rec;
      try {
        rec = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (rec.phase === 'pre_exec' && rec.auditRequestId) {
        preIds.add(rec.auditRequestId);
      } else if ((rec.phase === 'post_exec' || rec.phase === 'terminal_error') && rec.auditRequestId) {
        resolvedIds.add(rec.auditRequestId);
      } else if (rec.phase === 'recovery') {
        if (rec.auditRequestId) resolvedIds.add(rec.auditRequestId);
        if (Array.isArray(rec.recoveredPreExecIds)) {
          for (const id of rec.recoveredPreExecIds) resolvedIds.add(id);
        }
      }
    }
    const unresolvedIds = [...preIds].filter((id) => !resolvedIds.has(id));
    return { ok: true, unresolvedIds };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'AUDIT_LOG_UNREADABLE',
      detail: err && err.message ? err.message : String(err),
      unresolvedIds: []
    };
  }
}

function inspectIncidentMarker(incidentPath, auditFs = fs) {
  if (!incidentPath) return { present: false, readable: true, valid: false, incident: null };
  try {
    if (!auditFs.existsSync || !auditFs.existsSync(incidentPath)) {
      return { present: false, readable: true, valid: false, incident: null };
    }
  } catch (err) {
    return {
      present: true,
      readable: false,
      valid: false,
      errorCode: 'INCIDENT_MARKER_UNREADABLE',
      detail: err && err.message ? err.message : String(err)
    };
  }

  let rawBytes;
  try {
    rawBytes = auditFs.readFileSync(incidentPath);
  } catch (err) {
    return {
      present: true,
      readable: false,
      valid: false,
      errorCode: 'INCIDENT_MARKER_UNREADABLE',
      detail: err && err.message ? err.message : String(err)
    };
  }

  const buf = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(String(rawBytes), 'utf8');
  const markerSha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const markerBytes = buf.length;
  const rawText = buf.toString('utf8');
  try {
    const parsed = JSON.parse(rawText);
    return {
      present: true,
      readable: true,
      valid: true,
      markerSha256,
      markerBytes,
      incident: parsed
    };
  } catch (err) {
    return {
      present: true,
      readable: true,
      valid: false,
      markerSha256,
      markerBytes,
      rawBytes: buf,
      incident: {
        corruptIncidentFile: true,
        markerSha256,
        markerBytes,
        parseError: err && err.message ? err.message : String(err)
      }
    };
  }
}

function defaultInspectProcessIdentity(pid) {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 0) return null;
  try {
    const out = execFileSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${numPid}" -ErrorAction Stop; if (-not $p) { 'null' } else { @{ pid = [int]$p.ProcessId; processName = $p.Name; executablePath = $p.ExecutablePath; creationDate = [string]$p.CreationDate } | ConvertTo-Json -Compress }`
    ], { encoding: 'utf8', timeout: 5000 });
    const parsed = JSON.parse(out.trim());
    if (!parsed || !parsed.pid || !parsed.executablePath) return null;
    return parsed;
  } catch {
    return null;
  }
}

function defaultProbeHostState() {
  try {
    const out = execFileSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Add-Type 'using System; using System.Runtime.InteropServices; public class GovProbe { [StructLayout(LayoutKind.Sequential)] public struct PT { public int X, Y; } [DllImport("user32.dll")] public static extern bool GetCursorPos(out PT p); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); }'
$pt = New-Object GovProbe+PT; [void][GovProbe]::GetCursorPos([ref]$pt); $fg = [GovProbe]::GetForegroundWindow(); [uint32]$fp = 0; [void][GovProbe]::GetWindowThreadProcessId($fg, [ref]$fp); @{ fgPid = [int]$fp; cursorX = $pt.X; cursorY = $pt.Y } | ConvertTo-Json -Compress`
    ], { encoding: 'utf8', timeout: 4000 });
    return JSON.parse(out.trim());
  } catch {
    return null;
  }
}

function parseWindowsFromToolResult(result) {
  const windows = [];
  if (!result) return windows;
  if (result.structuredContent && Array.isArray(result.structuredContent.windows)) {
    for (const w of result.structuredContent.windows) {
      if (w && (w.pid !== undefined || w.window_id !== undefined || w.id !== undefined)) {
        windows.push(w);
      }
    }
    if (windows.length > 0) return windows;
  }
  if (!Array.isArray(result.content)) return windows;
  for (const item of result.content) {
    if (item && item.type === 'text' && typeof item.text === 'string') {
      try {
        const parsed = JSON.parse(item.text);
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed.windows)
            ? parsed.windows
            : [];
        for (const w of list) {
          if (w && (w.pid !== undefined || w.window_id !== undefined || w.id !== undefined)) {
            windows.push(w);
          }
        }
      } catch {
        // Ignore non-JSON text blocks
      }
    }
  }
  return windows;
}

function indexTokensFromWindowStateResult(result, tokenMap) {
  if (!result || !Array.isArray(result.content)) return;
  for (const item of result.content) {
    if (item && item.type === 'text' && typeof item.text === 'string') {
      const lines = item.text.split(/\r?\n/);
      let snapshotId = null;
      for (const line of lines) {
        const snapMatch = line.match(/snapshot_id=([A-Za-z0-9_-]+)/i);
        if (snapMatch) {
          snapshotId = snapMatch[1];
        }
        const idxMatch = line.match(/\[(\d+)\]\s+(.+)$/);
        if (snapshotId && idxMatch) {
          tokenMap.set(`${snapshotId}:${idxMatch[1]}`, idxMatch[2]);
        }
      }
    }
  }
}

function sanitizeErrorCodeAndDetail(err) {
  const msg = String(err && err.message ? err.message : err || 'Unknown error');
  if (msg.startsWith('UPSTREAM_TIMEOUT:') || msg.includes('Upstream timeout')) {
    return { errorCode: 'UPSTREAM_TIMEOUT', detail: msg.slice(0, 200) };
  }
  if (msg.startsWith('UPSTREAM_EXITED:') || msg.includes('Upstream cua-driver exited')) {
    return { errorCode: 'UPSTREAM_EXITED', detail: msg.slice(0, 200) };
  }
  if (msg.startsWith('MALFORMED_UPSTREAM_RESPONSE')) {
    return { errorCode: 'MALFORMED_UPSTREAM_RESPONSE', detail: 'Upstream driver emitted malformed JSON-RPC response.' };
  }
  if (msg.startsWith('UPSTREAM_PROTOCOL_ANOMALY')) {
    return { errorCode: 'UPSTREAM_PROTOCOL_ANOMALY', detail: msg.slice(0, 200) };
  }
  return { errorCode: 'UPSTREAM_TRANSPORT_ERROR', detail: msg.slice(0, 200) };
}

function hasValidToolResponsePayload(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false;
  const hasContent = Array.isArray(result.content) && result.content.some((c) => {
    if (!c || typeof c !== 'object') return false;
    if (c.type === 'text') return typeof c.text === 'string' && c.text.trim().length > 0;
    if (c.type === 'image') return typeof c.data === 'string' && c.data.length > 0;
    return true;
  });
  const hasStructured = Boolean(
    result.structuredContent &&
    typeof result.structuredContent === 'object' &&
    !Array.isArray(result.structuredContent) &&
    Object.keys(result.structuredContent).length > 0
  );
  return hasContent || hasStructured;
}

function classifyToolResult(toolName, args, upstreamResp, evidenceContext = {}) {
  if (!upstreamResp || typeof upstreamResp !== 'object' || upstreamResp.error) {
    return RESULT_CLASSIFICATIONS.ERROR;
  }
  if (!upstreamResp.result || typeof upstreamResp.result !== 'object' || Array.isArray(upstreamResp.result)) {
    return RESULT_CLASSIFICATIONS.UNVERIFIABLE;
  }
  if (upstreamResp.result.isError === true) {
    return RESULT_CLASSIFICATIONS.ERROR;
  }
  if (!hasValidToolResponsePayload(upstreamResp.result)) {
    return RESULT_CLASSIFICATIONS.UNVERIFIABLE;
  }

  const sc = (upstreamResp.result.structuredContent && typeof upstreamResp.result.structuredContent === 'object')
    ? upstreamResp.result.structuredContent
    : {};

  if (sc.effect === 'unverifiable' || sc.status === 'unknown' || sc.status === 'unverifiable') {
    return RESULT_CLASSIFICATIONS.UNVERIFIABLE;
  }

  if (MUTATING_INTERACTION_TOOLS.has(toolName)) {
    return RESULT_CLASSIFICATIONS.COMMAND_ACCEPTED;
  }

  if (toolName === 'get_window_state' && args && args.screenshot_out_file) {
    const pre = evidenceContext.preScreenshot || { exists: false, size: 0, mtimeMs: 0, sha256: null };
    const post = evidenceContext.postScreenshot || snapshotFileEvidence(args.screenshot_out_file, evidenceContext.fsOps || fs);
    if (!post.exists || post.size <= 0) {
      return RESULT_CLASSIFICATIONS.UNVERIFIABLE;
    }
    const isFresh = !pre.exists ||
      post.mtimeMs !== pre.mtimeMs ||
      post.size !== pre.size ||
      post.sha256 !== pre.sha256;
    return isFresh ? RESULT_CLASSIFICATIONS.CONFIRMED : RESULT_CLASSIFICATIONS.UNVERIFIABLE;
  }

  if (toolName === 'verify_state') {
    if (sc.matched === true || sc.verified === true) {
      return RESULT_CLASSIFICATIONS.CONFIRMED;
    }
    return RESULT_CLASSIFICATIONS.UNVERIFIABLE;
  }

  return RESULT_CLASSIFICATIONS.CONFIRMED;
}

function parseCliArgs(argv) {
  const opts = {
    mode: 'readonly',
    recoverAuditDegraded: false,
    allowProcesses: ['GovernanceV2Desktop'],
    allowTitlePrefixes: ['Governance V2'],
    allowExecutables: [],
    allowExecutableSha256: [],
    allowScreenshotDir: null,
    probeHostState: false,
    upstreamTimeoutMs: 15000,
    driverPath: process.env.CUA_DRIVER_BINARY ||
      path.join(process.env.LOCALAPPDATA || '', 'Governance', 'cua-prototype', 'bin', 'v0.76.7', 'cua-driver.exe'),
    driverHome: process.env.CUA_DRIVER_RS_HOME ||
      path.join(process.env.LOCALAPPDATA || '', 'Governance', 'cua-prototype', 'home'),
    policyFile: null,
    auditLog: null
  };

  const customProcs = [];
  const customPrefixes = [];
  const customExes = [];
  const customExeSha256 = [];

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--mode' && argv[i + 1]) {
      opts.mode = argv[++i];
    } else if (a === '--recover-audit-degraded') {
      opts.recoverAuditDegraded = true;
    } else if (a === '--allow-process' && argv[i + 1]) {
      customProcs.push(argv[++i]);
    } else if (a === '--allow-title-prefix' && argv[i + 1]) {
      customPrefixes.push(argv[++i]);
    } else if (a === '--allow-executable' && argv[i + 1]) {
      customExes.push(argv[++i]);
    } else if (a === '--allow-executable-sha256' && argv[i + 1]) {
      const spec = argv[++i];
      const eqIdx = spec.lastIndexOf('=');
      if (eqIdx <= 0) {
        throw new Error(`Invalid --allow-executable-sha256 format (expected <path>=<sha256>): ${spec}`);
      }
      const exePath = spec.slice(0, eqIdx).trim();
      const sha256 = spec.slice(eqIdx + 1).trim().toLowerCase();
      if (!exePath || !/^[0-9a-f]{64}$/.test(sha256)) {
        throw new Error(`Invalid --allow-executable-sha256 value (expected <path>=<64-hex-sha256>): ${spec}`);
      }
      customExeSha256.push({ path: exePath, sha256 });
    } else if (a === '--allow-screenshot-dir' && argv[i + 1]) {
      opts.allowScreenshotDir = argv[++i];
    } else if (a === '--probe-host-state') {
      opts.probeHostState = true;
    } else if (a === '--driver-path' && argv[i + 1]) {
      opts.driverPath = argv[++i];
    } else if (a === '--driver-home' && argv[i + 1]) {
      opts.driverHome = argv[++i];
    } else if (a === '--policy-file' && argv[i + 1]) {
      opts.policyFile = argv[++i];
    } else if (a === '--audit-log' && argv[i + 1]) {
      opts.auditLog = argv[++i];
    }
  }

  if (customProcs.length > 0) opts.allowProcesses = customProcs;
  if (customPrefixes.length > 0) opts.allowTitlePrefixes = customPrefixes;
  if (customExes.length > 0) opts.allowExecutables = customExes;
  if (customExeSha256.length > 0) opts.allowExecutableSha256 = customExeSha256;
  if (!['readonly', 'restricted', 'background-only'].includes(opts.mode)) {
    throw new Error(`Unsupported proxy mode: ${opts.mode}`);
  }
  if (!opts.policyFile) {
    const policyMap = {
      'readonly': 'governance-v2-readonly.yaml',
      'restricted': 'governance-v2-restricted.yaml',
      'background-only': 'governance-v2-background-only.yaml'
    };
    opts.policyFile = path.resolve(__dirname, '..', 'policies', policyMap[opts.mode]);
  }
  return opts;
}

function appendAndSyncRecord(auditLog, recordStr, auditFs = fs) {
  let fd = null;
  try {
    auditFs.mkdirSync(path.dirname(auditLog), { recursive: true });
    fd = auditFs.openSync(auditLog, 'a');
  } catch (err) {
    return {
      ok: false,
      errorCode: 'AUDIT_WRITE_FAILED',
      detail: `Failed to open audit log for recovery: ${err && err.message ? err.message : String(err)}`
    };
  }

  try {
    const buf = Buffer.from(recordStr, 'utf8');
    let offset = 0;
    while (offset < buf.length) {
      const written = auditFs.writeSync(fd, buf, offset, buf.length - offset);
      if (!Number.isInteger(written) || written <= 0) {
        return { ok: false, errorCode: 'AUDIT_WRITE_FAILED', detail: 'Zero-byte writeSync during recovery.' };
      }
      offset += written;
    }
  } catch (err) {
    try { auditFs.closeSync(fd); } catch { /* ignore */ }
    return {
      ok: false,
      errorCode: 'AUDIT_WRITE_FAILED',
      detail: `Recovery record write failed: ${err && err.message ? err.message : String(err)}`
    };
  }

  try {
    auditFs.fsyncSync(fd);
  } catch (err) {
    try { auditFs.closeSync(fd); } catch { /* ignore */ }
    return {
      ok: false,
      errorCode: 'AUDIT_SYNC_FAILED',
      detail: `Recovery record fsync failed: ${err && err.message ? err.message : String(err)}`
    };
  }

  try {
    auditFs.closeSync(fd);
  } catch {
    // close failure after successful fsync is non-fatal
  }
  return { ok: true };
}

function runOperationalAuditRecovery({ auditLog, auditFs = fs, maxCorruptMarkerBytes = MAX_CORRUPT_MARKER_BYTES } = {}) {
  if (!auditLog || typeof auditLog !== 'string' || !auditLog.trim() || auditLog.includes('\0')) {
    return {
      ok: false,
      status: RECOVERY_STATUSES.RECOVERY_BLOCKED,
      errorCode: 'AUDIT_CONFIG_REQUIRED',
      detail: 'Valid --audit-log path is required for recovery.'
    };
  }

  const incidentPath = getIncidentFilePath(auditLog);
  const marker = inspectIncidentMarker(incidentPath, auditFs);
  if (marker.present && !marker.readable) {
    return {
      ok: false,
      status: RECOVERY_STATUSES.RECOVERY_BLOCKED,
      errorCode: marker.errorCode,
      detail: `Incident marker is unreadable; retaining marker untouched: ${marker.detail}`
    };
  }

  const logScan = findUnresolvedAuditPreExecs(auditLog, auditFs);
  if (!logScan.ok) {
    return {
      ok: false,
      status: RECOVERY_STATUSES.RECOVERY_BLOCKED,
      errorCode: logScan.errorCode,
      detail: `Audit log unreadable; recovery blocked: ${logScan.detail}`
    };
  }

  const hasUnresolvedPreExecs = logScan.unresolvedIds.length > 0;
  if (!marker.present && !hasUnresolvedPreExecs) {
    return {
      ok: true,
      status: RECOVERY_STATUSES.NO_INCIDENT_PRESENT,
      recovered: false,
      incident: null
    };
  }

  let markerRawEncoding = null;
  let markerRawBase64 = null;
  if (marker.present && !marker.valid) {
    if (marker.markerBytes > maxCorruptMarkerBytes) {
      return {
        ok: false,
        status: RECOVERY_STATUSES.RECOVERY_BLOCKED,
        errorCode: 'INCIDENT_MARKER_TOO_LARGE',
        markerBytes: marker.markerBytes,
        maxCorruptMarkerBytes,
        detail: `Corrupt incident marker (${marker.markerBytes} bytes) exceeds maxCorruptMarkerBytes (${maxCorruptMarkerBytes}); retaining marker untouched.`
      };
    }
    try {
      markerRawEncoding = 'base64';
      markerRawBase64 = marker.rawBytes.toString('base64');
      const decoded = Buffer.from(markerRawBase64, 'base64');
      const decodedHash = crypto.createHash('sha256').update(decoded).digest('hex');
      if (decoded.length !== marker.markerBytes || decodedHash !== marker.markerSha256) {
        return {
          ok: false,
          status: RECOVERY_STATUSES.RECOVERY_BLOCKED,
          errorCode: 'EVIDENCE_VERIFICATION_FAILED',
          detail: 'Preserved corrupt marker bytes failed SHA-256 verification; retaining marker untouched.'
        };
      }
    } catch (err) {
      return {
        ok: false,
        status: RECOVERY_STATUSES.RECOVERY_BLOCKED,
        errorCode: 'EVIDENCE_VERIFICATION_FAILED',
        detail: `Failed to preserve corrupt marker bytes: ${err && err.message ? err.message : String(err)}`
      };
    }
  }

  const record = JSON.stringify({
    timestamp: new Date().toISOString(),
    auditLayer: 'proxy',
    mode: 'operational-recovery',
    phase: 'recovery',
    auditRequestId: marker.incident?.auditRequestId || logScan.unresolvedIds[0] || null,
    operation: 'audit_degraded_recovered',
    tool: null,
    policyDecision: 'INFO',
    resultClassification: RESULT_CLASSIFICATIONS.CONFIRMED,
    errorCode: null,
    incidentFilePresent: marker.present,
    corruptIncidentFile: marker.present && !marker.valid,
    markerSha256: marker.markerSha256 || null,
    markerBytes: marker.markerBytes ?? null,
    markerRawEncoding,
    markerRawBase64,
    recoveredPreExecIds: logScan.unresolvedIds,
    incident: marker.incident
  }) + '\n';

  const syncRes = appendAndSyncRecord(auditLog, record, auditFs);
  if (!syncRes.ok) {
    return {
      ok: false,
      status: RECOVERY_STATUSES.RECOVERY_BLOCKED,
      errorCode: syncRes.errorCode,
      detail: `Operational recovery blocked; incident evidence preserved: ${syncRes.detail}`
    };
  }

  if (marker.present) {
    try {
      auditFs.unlinkSync(incidentPath);
    } catch (err) {
      return {
        ok: false,
        status: RECOVERY_STATUSES.RECOVERY_BLOCKED,
        errorCode: 'INCIDENT_CLEAR_FAILED',
        detail: `Recovery record synced, but failed to clear incident marker: ${err && err.message ? err.message : String(err)}`
      };
    }
  }

  return {
    ok: true,
    status: RECOVERY_STATUSES.RECOVERED,
    recovered: true,
    corruptIncidentFile: marker.present && !marker.valid,
    markerSha256: marker.markerSha256 || null,
    markerBytes: marker.markerBytes ?? null,
    markerRawEncoding,
    recoveredPreExecIds: logScan.unresolvedIds,
    incident: marker.incident
  };
}

class GovernanceCuaProxy {
  constructor(options) {
    this.mode = options.mode || 'readonly';
    this.allowProcesses = new Set((options.allowProcesses || ['GovernanceV2Desktop']).map(normalizeProcessName));
    this.allowTitlePrefixes = (options.allowTitlePrefixes || ['Governance V2']).map((s) => String(s));
    this.allowExecutables = new Set((options.allowExecutables || []).map(canonicalizeWindowsPath).filter(Boolean));
    this.allowExecutableSha256 = new Map();
    const rawPinned = options.allowExecutableSha256 instanceof Map
      ? Array.from(options.allowExecutableSha256.entries()).map(([p, s]) => ({ path: p, sha256: s }))
      : (options.allowExecutableSha256 || []);
    for (const entry of rawPinned) {
      if (!entry || !entry.path || !entry.sha256) continue;
      const canon = canonicalizeWindowsPath(entry.path);
      const sha = String(entry.sha256).trim().toLowerCase();
      if (canon && /^[0-9a-f]{64}$/.test(sha)) {
        this.allowExecutableSha256.set(canon, sha);
        this.allowExecutables.add(canon);
      }
    }
    this.hashFileFn = options.hashFileFn || ((filePath) => {
      try {
        const buf = fs.readFileSync(filePath);
        return crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
      } catch {
        return null;
      }
    });
    this.allowScreenshotDir = options.allowScreenshotDir ? path.resolve(options.allowScreenshotDir) : null;
    this.probeHostState = Boolean(options.probeHostState);
    this.upstreamTimeoutMs = options.upstreamTimeoutMs || 15000;
    this.driverPath = options.driverPath;
    this.driverHome = options.driverHome;
    this.policyFile = options.policyFile;
    this.auditLog = options.auditLog || null;
    this.auditFs = options.auditFs || fs;
    this.evidenceFs = options.evidenceFs || fs;
    this.spawnFn = options.spawnFn || spawn;
    this.inspectProcessFn = options.inspectProcessFn || defaultInspectProcessIdentity;
    this.probeHostStateFn = options.probeHostStateFn || (this.probeHostState ? defaultProbeHostState : () => null);
    this.child = null;
    this.pending = new Map();
    this.expiredRequests = new Map();
    this.unknownResponseCount = 0;
    this.internalIdCounter = 900000;
    this.windowCache = new Map();
    this.processIdentityCache = new Map();
    this.tokenLabelCache = new Map();
    this.auditInitialized = false;
    this.auditDegraded = false;
    this.auditDegradedState = null;
    this.pendingAuditIncident = null;
    this.upstreamCorrupted = false;
    this.upstreamCorruptionReason = null;
    this.stdoutBuf = '';
    this.onClientMessage = options.onClientMessage || ((msg) => {
      process.stdout.write(JSON.stringify(msg) + '\n');
    });
  }

  _allowedToolsSet() {
    if (this.mode === 'readonly') return READONLY_TOOLS;
    if (this.mode === 'background-only') return BACKGROUND_ONLY_TOOLS;
    return RESTRICTED_INTERACTION_TOOLS;
  }

  _hasValidAuditConfig() {
    return typeof this.auditLog === 'string' && this.auditLog.trim().length > 0 && !this.auditLog.includes('\0');
  }

  _loadPersistedIncidentOnStartup() {
    if (!this.auditLog) return;
    const incidentPath = getIncidentFilePath(this.auditLog);
    const marker = inspectIncidentMarker(incidentPath, this.auditFs);
    const logScan = findUnresolvedAuditPreExecs(this.auditLog, this.auditFs);

    if (marker.present) {
      this.auditDegraded = true;
      this.auditDegradedState = AUDIT_DEGRADED_STATES.PERSISTED;
      if (!marker.readable) {
        this.pendingAuditIncident = { unreadableIncidentFile: true, errorCode: marker.errorCode, detail: marker.detail };
      } else {
        this.pendingAuditIncident = marker.incident;
      }
      return;
    }

    if (!logScan.ok) {
      this.auditDegraded = true;
      this.auditDegradedState = AUDIT_DEGRADED_STATES.PERSISTENCE_UNAVAILABLE;
      this.pendingAuditIncident = { errorCode: logScan.errorCode, detail: logScan.detail };
      return;
    }

    if (logScan.unresolvedIds.length > 0) {
      this.auditDegraded = true;
      this.auditDegradedState = AUDIT_DEGRADED_STATES.PERSISTENCE_UNAVAILABLE;
      this.pendingAuditIncident = {
        detectedFromAuditLog: true,
        unresolvedPreExecIds: logScan.unresolvedIds
      };
    }
  }

  _enterAuditDegraded(incident) {
    this.auditDegraded = true;
    this.pendingAuditIncident = incident;
    const incidentPath = getIncidentFilePath(this.auditLog);
    if (!incidentPath) {
      this.auditDegradedState = AUDIT_DEGRADED_STATES.PERSISTENCE_UNAVAILABLE;
      return { persisted: false, state: this.auditDegradedState, error: 'Missing incident marker path.' };
    }
    try {
      this.auditFs.mkdirSync(path.dirname(incidentPath), { recursive: true });
      this.auditFs.writeFileSync(incidentPath, JSON.stringify(incident, null, 2), 'utf8');
      this.auditDegradedState = AUDIT_DEGRADED_STATES.PERSISTED;
      return { persisted: true, state: this.auditDegradedState };
    } catch (err) {
      const errMsg = err && err.message ? err.message : String(err);
      this.auditDegradedState = AUDIT_DEGRADED_STATES.PERSISTENCE_UNAVAILABLE;
      this.pendingAuditIncident = { ...incident, markerPersistError: errMsg };
      return { persisted: false, state: this.auditDegradedState, error: errMsg };
    }
  }

  validateAuditWritable() {
    if (!this._hasValidAuditConfig()) {
      return { ok: false, errorCode: 'AUDIT_CONFIG_REQUIRED', detail: 'A valid non-empty auditLog path is required.' };
    }
    try {
      const dir = path.dirname(this.auditLog);
      this.auditFs.mkdirSync(dir, { recursive: true });
      const fd = this.auditFs.openSync(this.auditLog, 'a');
      this.auditFs.closeSync(fd);
      this.auditInitialized = true;
      return { ok: true };
    } catch (err) {
      this.auditInitialized = false;
      return {
        ok: false,
        errorCode: 'AUDIT_WRITE_FAILED',
        detail: `Audit path initialization failed: ${err && err.message ? err.message : String(err)}`
      };
    }
  }

  writeAuditRecord(entry) {
    if (!this.auditLog && this.mode !== 'background-only') return { ok: true };
    const initCheck = this.auditInitialized ? { ok: true } : this.validateAuditWritable();
    if (!initCheck.ok) return initCheck;
    try {
      const line = JSON.stringify({
        timestamp: new Date().toISOString(),
        auditLayer: 'proxy',
        mode: this.mode,
        ...entry
      }) + '\n';
      this.auditFs.appendFileSync(this.auditLog, line, 'utf8');
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        errorCode: 'AUDIT_WRITE_FAILED',
        detail: `Audit write failed: ${err && err.message ? err.message : String(err)}`
      };
    }
  }

  recoverAuditDegraded() {
    if (!this.auditDegraded) {
      return { ok: true, status: RECOVERY_STATUSES.NO_INCIDENT_PRESENT, recovered: false };
    }
    const res = runOperationalAuditRecovery({ auditLog: this.auditLog, auditFs: this.auditFs });
    if (!res.ok) return res;
    this.auditDegraded = false;
    this.auditDegradedState = null;
    this.pendingAuditIncident = null;
    return res;
  }

  _recordExpiredRequest(id, meta) {
    if (this.expiredRequests.size >= MAX_EXPIRED_TRACKING) {
      const oldest = this.expiredRequests.keys().next().value;
      if (oldest !== undefined) this.expiredRequests.delete(oldest);
    }
    this.expiredRequests.set(id, {
      ...meta,
      expiredAtUtc: new Date().toISOString()
    });
  }

  _failAllPendingUpstream(reason, detail) {
    this.upstreamCorrupted = true;
    this.upstreamCorruptionReason = reason;
    const entries = [...this.pending.entries()];
    this.pending.clear();
    for (const [id, entry] of entries) {
      clearTimeout(entry.timer);
      this._recordExpiredRequest(id, {
        kind: entry.isInternal ? 'internal' : 'client',
        auditRequestId: entry.auditRequestId || null,
        method: entry.method || null
      });
      entry.reject(new Error(`${reason}: ${detail}`));
    }
  }

  start() {
    if (this.child) return;
    if (this.auditLog) {
      this._loadPersistedIncidentOnStartup();
      this.validateAuditWritable();
    }
    const env = {
      ...process.env,
      CUA_DRIVER_RS_HOME: this.driverHome,
      CUA_DRIVER_POLICY_FILE: this.policyFile
    };
    this.child = this.spawnFn(this.driverPath, ['mcp', '--direct'], {
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    this.child.stdout.on('data', (chunk) => this._onUpstreamData(chunk));
    this.child.stderr.on('data', (chunk) => {
      try {
        if (this._hasValidAuditConfig()) {
          this.writeAuditRecord({
            phase: 'diagnostic',
            operation: 'driver_stderr',
            tool: null,
            policyDecision: 'INFO',
            resultClassification: 'INFO',
            errorCode: null,
            detail: chunk.toString('utf8').trim().slice(0, 300)
          });
        }
      } catch {
        // non-recursive diagnostic logging
      }
    });
    this.child.on('exit', (code, signal) => {
      this._failAllPendingUpstream('UPSTREAM_EXITED', `Upstream cua-driver exited (code=${code}, signal=${signal})`);
    });
  }

  stop() {
    if (this.child && !this.child.killed) {
      this.child.kill();
    }
  }

  _onUpstreamData(chunk) {
    this.stdoutBuf += chunk.toString('utf8');
    let idx;
    while ((idx = this.stdoutBuf.indexOf('\n')) >= 0) {
      const line = this.stdoutBuf.slice(0, idx).trim();
      this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        this._failAllPendingUpstream(
          'MALFORMED_UPSTREAM_RESPONSE',
          'Upstream stream emitted malformed JSON; correlation lost across pending operations.'
        );
        this.stop();
        return;
      }

      if (msg.id !== undefined) {
        if (this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          entry.resolve(msg);
          continue;
        }
        if (this.expiredRequests.has(msg.id)) {
          const expired = this.expiredRequests.get(msg.id);
          this.expiredRequests.delete(msg.id);
          try {
            if (this._hasValidAuditConfig()) {
              this.writeAuditRecord({
                phase: 'diagnostic',
                auditRequestId: expired.auditRequestId || null,
                operation: 'late_upstream_response',
                tool: expired.method || null,
                policyDecision: 'INFO',
                resultClassification: RESULT_CLASSIFICATIONS.OUTCOME_UNKNOWN,
                errorCode: 'LATE_UPSTREAM_RESPONSE',
                expiredKind: expired.kind,
                responseId: msg.id
              });
            }
          } catch {
            // non-recursive diagnostic
          }
          continue;
        }

        // Unknown response ID: never forward to client; record anomaly and enforce threshold
        this.unknownResponseCount += 1;
        try {
          if (this._hasValidAuditConfig()) {
            this.writeAuditRecord({
              phase: 'diagnostic',
              operation: 'unknown_upstream_response',
              tool: null,
              policyDecision: 'REFUSE',
              resultClassification: RESULT_CLASSIFICATIONS.ERROR,
              errorCode: 'UNKNOWN_UPSTREAM_RESPONSE_ID',
              responseId: msg.id,
              unknownResponseCount: this.unknownResponseCount
            });
          }
        } catch {
          // non-recursive diagnostic
        }
        if (this.unknownResponseCount >= MAX_UNKNOWN_UPSTREAM_RESPONSES) {
          this._failAllPendingUpstream(
            'UPSTREAM_PROTOCOL_ANOMALY',
            'Repeated unknown upstream response IDs observed; terminating desynchronized stream.'
          );
          this.stop();
          return;
        }
        continue;
      }

      if (typeof msg.method === 'string') {
        this.onClientMessage(msg);
      }
    }
  }

  _sendUpstream(msg, timeoutMs = this.upstreamTimeoutMs, meta = {}) {
    if (this.upstreamCorrupted) {
      return Promise.reject(new Error(`UPSTREAM_STREAM_CORRUPTED: ${this.upstreamCorruptionReason}`));
    }
    if (!this.child || this.child.killed) {
      return Promise.reject(new Error('UPSTREAM_EXITED: Upstream driver is not running'));
    }
    if (msg.id === undefined) {
      try {
        this.child.stdin.write(JSON.stringify(msg) + '\n');
        return Promise.resolve(null);
      } catch (err) {
        return Promise.reject(new Error(`UPSTREAM_TRANSPORT_ERROR: ${err && err.message ? err.message : String(err)}`));
      }
    }
    const isInternal = Boolean(meta.isInternal);
    const auditRequestId = meta.auditRequestId || null;
    const methodLabel = meta.method || (msg.params && msg.params.name) || msg.method || null;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(msg.id);
        this._recordExpiredRequest(msg.id, {
          kind: isInternal ? 'internal' : 'client',
          auditRequestId,
          method: methodLabel
        });
        reject(new Error(`UPSTREAM_TIMEOUT: Upstream timeout for ${methodLabel || 'request'} id=${msg.id}`));
      }, timeoutMs);
      this.pending.set(msg.id, { resolve, reject, timer, isInternal, auditRequestId, method: methodLabel });
      try {
        this.child.stdin.write(JSON.stringify(msg) + '\n');
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(msg.id);
        reject(new Error(`UPSTREAM_TRANSPORT_ERROR: ${err && err.message ? err.message : String(err)}`));
      }
    });
  }

  _updateWindowCache(windows) {
    for (const w of windows) {
      const pid = Number(w.pid);
      const wid = w.window_id !== undefined ? w.window_id : w.id;
      const appName = w.app_name || w.app || w.process_name || w.executable || '';
      const title = w.title || '';
      if (Number.isFinite(pid) && wid !== undefined && wid !== null) {
        this.windowCache.set(`${pid}:${String(wid)}`, { pid, window_id: wid, app: appName, title });
      }
    }
  }

  _isAllowedWindowRecord(rec) {
    if (!rec) return false;
    const procMatch = this.allowProcesses.has(normalizeProcessName(rec.app));
    const titleMatch = this.allowTitlePrefixes.length === 0 ||
      this.allowTitlePrefixes.some((p) => String(rec.title || '').startsWith(p));
    return procMatch && titleMatch;
  }

  _verifyProcessIdentity(pid) {
    const numPid = Number(pid);
    if (!Number.isInteger(numPid) || numPid <= 0) {
      return { ok: false, reason: 'PROCESS_IDENTITY_UNVERIFIED', detail: `Invalid PID: ${pid}`, identity: null };
    }
    const cached = this.processIdentityCache.get(numPid);
    const info = (cached && (Date.now() - cached.verifiedAtMs) < 5000)
      ? cached
      : this.inspectProcessFn(numPid);

    if (!info || !info.executablePath || !info.processName) {
      this.processIdentityCache.delete(numPid);
      return {
        ok: false,
        reason: 'PROCESS_IDENTITY_UNVERIFIED',
        detail: `Unable to verify OS process identity and executable path for pid=${numPid}.`,
        identity: { pid: numPid, executablePath: null, creationDate: null, verified: false }
      };
    }

    const procMatch = this.allowProcesses.has(normalizeProcessName(info.processName));
    const canonExe = canonicalizeWindowsPath(info.executablePath);
    const exeMatch = this.allowExecutables.size === 0 || this.allowExecutables.has(canonExe);
    const expectedSha256 = this.allowExecutableSha256.get(canonExe) || null;
    const identity = {
      pid: numPid,
      processName: info.processName,
      executablePath: info.executablePath,
      creationDate: info.creationDate || null,
      verified: procMatch && exeMatch
    };

    if (!procMatch || !exeMatch) {
      this.processIdentityCache.delete(numPid);
      return {
        ok: false,
        reason: 'TARGET_OUT_OF_ALLOWLIST',
        detail: `Process pid=${numPid} (${info.processName}, ${info.executablePath}) is outside the Governance V2 allowlist.`,
        identity
      };
    }

    if (expectedSha256) {
      const actualSha256 = this.hashFileFn(info.executablePath);
      const normActual = actualSha256 ? String(actualSha256).trim().toLowerCase() : null;
      identity.executableSha256 = normActual;
      identity.sha256Verified = Boolean(normActual && normActual === expectedSha256);
      if (!identity.sha256Verified) {
        identity.verified = false;
        this.processIdentityCache.delete(numPid);
        return {
          ok: false,
          reason: 'EXECUTABLE_HASH_MISMATCH',
          detail: `Process pid=${numPid} (${info.executablePath}) failed SHA-256 verification (actual=${normActual || 'UNREADABLE'} expected=${expectedSha256}).`,
          identity
        };
      }
    }

    this.processIdentityCache.set(numPid, { ...info, verifiedAtMs: Date.now() });
    return { ok: true, identity };
  }

  async _refreshWindows() {
    this.internalIdCounter += 1;
    const resp = await this._sendUpstream({
      jsonrpc: '2.0',
      id: this.internalIdCounter,
      method: 'tools/call',
      params: { name: 'list_windows', arguments: {} }
    }, Math.min(10000, this.upstreamTimeoutMs), { isInternal: true, method: 'internal:list_windows' });
    if (resp && resp.result) {
      const wins = parseWindowsFromToolResult(resp.result);
      this._updateWindowCache(wins);
      return wins;
    }
    return [];
  }

  _checkBackgroundSafetyArgs(toolName, args) {
    if (!args || typeof args !== 'object') return { ok: true };
    const scope = String(args.scope || '').toLowerCase();
    if (scope === 'desktop' || scope === 'global') {
      return { ok: false, reason: 'DESKTOP_SCOPE_FORBIDDEN', detail: 'Desktop-wide pointer/keyboard scope is disallowed.' };
    }

    if (this.mode === 'background-only') {
      if (String(args.delivery_mode || '').toLowerCase() === 'foreground') {
        return { ok: false, reason: 'FOREGROUND_DELIVERY_FORBIDDEN', detail: `delivery_mode='foreground' is forbidden in background-only mode.` };
      }
      if (args.foreground_fallback === true) {
        return { ok: false, reason: 'FOREGROUND_DELIVERY_FORBIDDEN', detail: 'foreground_fallback=true is forbidden in background-only mode.' };
      }
      if (args.screenshot_out_file && this.allowScreenshotDir) {
        if (!isPathInsideDir(args.screenshot_out_file, this.allowScreenshotDir)) {
          return {
            ok: false,
            reason: 'FILESYSTEM_MUTATION_FORBIDDEN',
            detail: `screenshot_out_file must remain inside allowlisted directory '${this.allowScreenshotDir}'.`
          };
        }
      }
      if (['click', 'double_click', 'right_click'].includes(toolName) && args.element_token) {
        const label = this.tokenLabelCache.get(String(args.element_token)) || '';
        for (const blocked of PROTECTED_APPROVAL_LABELS) {
          if (label.includes(blocked)) {
            return {
              ok: false,
              reason: 'OWNER_APPROVAL_ACTION_FORBIDDEN',
              detail: `CUA is forbidden from invoking protected Owner approval control '${blocked}'.`
            };
          }
        }
      }
    }

    return { ok: true };
  }

  async _validateSingleWindowTarget(toolName, pid, wid) {
    if (!Number.isFinite(pid)) {
      return { ok: false, reason: 'MISSING_TARGET_PID', detail: `Tool '${toolName}' requires an explicit allowlisted pid.` };
    }

    const procCheck = this._verifyProcessIdentity(pid);
    if (!procCheck.ok) {
      return { ok: false, reason: procCheck.reason, detail: procCheck.detail, identity: procCheck.identity };
    }

    let rec = wid !== null && wid !== undefined ? this.windowCache.get(`${pid}:${String(wid)}`) : null;
    if (!rec) {
      await this._refreshWindows();
      if (wid !== null && wid !== undefined) {
        rec = this.windowCache.get(`${pid}:${String(wid)}`);
      } else {
        for (const v of this.windowCache.values()) {
          if (v.pid === pid) {
            rec = v;
            break;
          }
        }
      }
    }

    if (!rec) {
      return {
        ok: false,
        reason: 'TARGET_WINDOW_NOT_FOUND',
        detail: `No active window found for pid=${pid} window_id=${wid}`,
        identity: procCheck.identity
      };
    }
    if (!this._isAllowedWindowRecord(rec)) {
      return {
        ok: false,
        reason: 'TARGET_OUT_OF_ALLOWLIST',
        detail: `Target app='${rec.app}' title='${rec.title}' (pid=${pid}) is outside the Governance V2 allowlist.`,
        identity: procCheck.identity
      };
    }
    return { ok: true, target: rec, identity: procCheck.identity };
  }

  async _validateTargetArgs(toolName, args) {
    const argCheck = this._checkBackgroundSafetyArgs(toolName, args);
    if (!argCheck.ok) return argCheck;

    const outerPid = args.pid !== undefined ? Number(args.pid) : null;
    const outerWid = args.window_id !== undefined ? args.window_id : null;
    const outerCheck = await this._validateSingleWindowTarget(toolName, outerPid, outerWid);
    if (!outerCheck.ok) return outerCheck;

    if (toolName === 'run_steps') {
      if (args.app !== undefined || args.window !== undefined) {
        return {
          ok: false,
          reason: 'STEP_TARGET_OVERRIDE_FORBIDDEN',
          detail: 'run_steps app/window string target overrides are forbidden; specify explicit allowlisted pid/window_id.',
          identity: outerCheck.identity
        };
      }
      if (!Array.isArray(args.steps) || args.steps.length === 0) {
        return { ok: false, reason: 'INVALID_RUN_STEPS', detail: 'run_steps requires a non-empty steps array.', identity: outerCheck.identity };
      }
      const allowedSet = this._allowedToolsSet();
      for (let i = 0; i < args.steps.length; i += 1) {
        const step = args.steps[i];
        const stepTool = step && step.tool;
        const stepArgs = (step && step.args && typeof step.args === 'object') ? step.args : {};
        if (!stepTool || stepTool === 'run_steps' || !allowedSet.has(stepTool)) {
          return {
            ok: false,
            reason: (this.mode === 'background-only' && FOREGROUND_ACTIVATION_TOOLS.has(stepTool))
              ? 'FOREGROUND_ACTIVATION_FORBIDDEN'
              : 'STEP_TOOL_FORBIDDEN',
            detail: `Nested step[${i}] tool '${stepTool}' is not allowed in ${this.mode} mode.`,
            identity: outerCheck.identity
          };
        }
        if (stepArgs.app !== undefined || stepArgs.window !== undefined) {
          return {
            ok: false,
            reason: 'STEP_TARGET_OVERRIDE_FORBIDDEN',
            detail: `Nested step[${i}] app/window string overrides are forbidden.`,
            identity: outerCheck.identity
          };
        }
        const stepSafety = this._checkBackgroundSafetyArgs(stepTool, stepArgs);
        if (!stepSafety.ok) {
          return { ...stepSafety, identity: outerCheck.identity };
        }
        if (WINDOW_TARGETED_TOOLS.has(stepTool)) {
          const effPid = stepArgs.pid !== undefined ? Number(stepArgs.pid) : outerPid;
          const effWid = stepArgs.window_id !== undefined ? stepArgs.window_id : outerWid;
          const stepTargetCheck = await this._validateSingleWindowTarget(stepTool, effPid, effWid);
          if (!stepTargetCheck.ok) {
            return stepTargetCheck;
          }
        }
      }
    }

    return outerCheck;
  }

  _refusalResponse(id, reason, detail, extra = {}) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32003,
        message: `REFUSED [${reason}]: ${detail}`,
        data: { status: RESULT_CLASSIFICATIONS.REFUSED, reason, detail, ...extra }
      }
    };
  }

  _errorResponse(id, code, status, reason, detail, extra = {}) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code,
        message: `${status} [${reason}]: ${detail}`,
        data: { status, reason, detail, ...extra }
      }
    };
  }

  async handleClientMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.id === undefined) {
      if (this.mode === 'background-only' && !ALLOWED_BACKGROUND_NOTIFICATIONS.has(msg.method)) {
        const auditRequestId = crypto.randomUUID();
        const op = `notification:${msg.method || 'unknown'}`;
        const refAudit = this.writeAuditRecord({
          phase: 'refused',
          auditRequestId,
          operation: op,
          tool: msg.params && msg.params.name ? msg.params.name : null,
          policyDecision: 'REFUSE',
          resultClassification: RESULT_CLASSIFICATIONS.REFUSED,
          errorCode: 'NOTIFICATION_FORBIDDEN'
        });
        if (!refAudit.ok) {
          this._enterAuditDegraded({
            auditRequestId,
            operation: op,
            tool: msg.params && msg.params.name ? msg.params.name : null,
            failedAtUtc: new Date().toISOString(),
            reason: 'NOTIFICATION_AUDIT_WRITE_FAILED',
            detail: refAudit.detail
          });
        }
        return;
      }
      try {
        await this._sendUpstream(msg);
      } catch {
        // notifications do not return JSON-RPC errors
      }
      return;
    }

    if (msg.method === 'tools/call') {
      const auditRequestId = crypto.randomUUID();
      const toolName = msg.params && msg.params.name;
      const args = (msg.params && msg.params.arguments) || {};

      if (this.mode === 'background-only' && !this._hasValidAuditConfig()) {
        this.onClientMessage(this._errorResponse(
          msg.id,
          -32004,
          RESULT_CLASSIFICATIONS.ERROR,
          'AUDIT_CONFIG_REQUIRED',
          'background-only mode requires a valid auditLog configuration.',
          { driverInvoked: false, auditRequestId }
        ));
        return;
      }

      if (!this.auditDegraded && this.auditLog) {
        this._loadPersistedIncidentOnStartup();
      }

      if (this.auditDegraded) {
        this.onClientMessage(this._errorResponse(
          msg.id,
          -32007,
          RESULT_CLASSIFICATIONS.ERROR,
          'AUDIT_DEGRADED',
          `Proxy is in audit-degraded state (${this.auditDegradedState || AUDIT_DEGRADED_STATES.PERSISTENCE_UNAVAILABLE}); run --recover-audit-degraded before resuming.`,
          {
            driverInvoked: false,
            auditDegraded: true,
            auditDegradedState: this.auditDegradedState,
            auditRequestId,
            incident: this.pendingAuditIncident
          }
        ));
        return;
      }

      if (this.upstreamCorrupted) {
        this.writeAuditRecord({
          phase: 'refused',
          auditRequestId,
          operation: `tools/call:${toolName}`,
          tool: toolName,
          policyDecision: 'REFUSE',
          resultClassification: RESULT_CLASSIFICATIONS.ERROR,
          errorCode: 'UPSTREAM_STREAM_CORRUPTED'
        });
        this.onClientMessage(this._errorResponse(
          msg.id,
          -32008,
          RESULT_CLASSIFICATIONS.ERROR,
          'UPSTREAM_STREAM_CORRUPTED',
          `Upstream driver stream is desynchronized (${this.upstreamCorruptionReason}); restart proxy before sending new operations.`,
          { driverInvoked: false, upstreamReason: this.upstreamCorruptionReason, auditRequestId }
        ));
        return;
      }

      const allowedSet = this._allowedToolsSet();
      if (!allowedSet.has(toolName)) {
        const reason = this.mode === 'readonly'
          ? 'READONLY_MODE_POLICY'
          : (this.mode === 'background-only' && FOREGROUND_ACTIVATION_TOOLS.has(toolName))
            ? 'FOREGROUND_ACTIVATION_FORBIDDEN'
            : 'TOOL_NOT_ALLOWLISTED';
        const detail = `Tool '${toolName}' is refused under mode='${this.mode}'.`;
        const refAudit = this.writeAuditRecord({
          phase: 'refused',
          auditRequestId,
          operation: `tools/call:${toolName}`,
          tool: toolName,
          targetProcessIdentity: args.pid ? { pid: args.pid, verified: false } : null,
          targetWindowHandle: args.window_id ?? null,
          policyDecision: 'REFUSE',
          resultClassification: RESULT_CLASSIFICATIONS.REFUSED,
          errorCode: reason,
          verificationEvidenceRef: null,
          fgPidBefore: null,
          fgPidAfter: null,
          cursorBefore: null,
          cursorAfter: null
        });
        if (!refAudit.ok) {
          this.onClientMessage(this._errorResponse(
            msg.id, -32004, RESULT_CLASSIFICATIONS.ERROR, refAudit.errorCode, refAudit.detail,
            { phase: 'refused', driverInvoked: false, auditRequestId }
          ));
          return;
        }
        this.onClientMessage(this._refusalResponse(msg.id, reason, detail, { tool: toolName, auditRequestId }));
        return;
      }

      let verifiedIdentity = null;
      if (WINDOW_TARGETED_TOOLS.has(toolName)) {
        let check;
        try {
          check = await this._validateTargetArgs(toolName, args);
        } catch (err) {
          const san = sanitizeErrorCodeAndDetail(err);
          const term = this.writeAuditRecord({
            phase: 'terminal_error',
            auditRequestId,
            operation: `tools/call:${toolName}`,
            tool: toolName,
            targetProcessIdentity: null,
            targetWindowHandle: args.window_id ?? null,
            policyDecision: 'REFUSE',
            resultClassification: RESULT_CLASSIFICATIONS.OUTCOME_UNKNOWN,
            errorCode: san.errorCode,
            errorDetail: san.detail
          });
          if (!term.ok) {
            this._enterAuditDegraded({
              auditRequestId, tool: toolName, failedAtUtc: new Date().toISOString(),
              originalClassification: RESULT_CLASSIFICATIONS.OUTCOME_UNKNOWN, detail: term.detail
            });
          }
          this.onClientMessage(this._errorResponse(
            msg.id, -32005, RESULT_CLASSIFICATIONS.OUTCOME_UNKNOWN, san.errorCode, san.detail,
            { driverInvoked: false, auditRequestId }
          ));
          return;
        }
        verifiedIdentity = check.identity || null;
        if (!check.ok) {
          const refAudit = this.writeAuditRecord({
            phase: 'refused',
            auditRequestId,
            operation: `tools/call:${toolName}`,
            tool: toolName,
            targetProcessIdentity: verifiedIdentity,
            targetWindowHandle: args.window_id ?? null,
            policyDecision: 'REFUSE',
            resultClassification: RESULT_CLASSIFICATIONS.REFUSED,
            errorCode: check.reason,
            verificationEvidenceRef: null,
            fgPidBefore: null,
            fgPidAfter: null,
            cursorBefore: null,
            cursorAfter: null
          });
          if (!refAudit.ok) {
            this.onClientMessage(this._errorResponse(
              msg.id, -32004, RESULT_CLASSIFICATIONS.ERROR, refAudit.errorCode, refAudit.detail,
              { phase: 'refused', driverInvoked: false, auditRequestId }
            ));
            return;
          }
          this.onClientMessage(this._refusalResponse(msg.id, check.reason, check.detail, { tool: toolName, pid: args.pid ?? null, auditRequestId }));
          return;
        }
      }

      const hostBefore = this.probeHostStateFn();
      const preScreenshot = (toolName === 'get_window_state' && args.screenshot_out_file)
        ? snapshotFileEvidence(args.screenshot_out_file, this.evidenceFs)
        : null;

      const preAudit = this.writeAuditRecord({
        phase: 'pre_exec',
        auditRequestId,
        operation: `tools/call:${toolName}`,
        tool: toolName,
        targetProcessIdentity: verifiedIdentity,
        targetWindowHandle: args.window_id ?? null,
        policyDecision: 'ALLOW',
        resultClassification: 'COMMAND_PENDING',
        errorCode: null,
        verificationEvidenceRef: args.screenshot_out_file || null,
        fgPidBefore: hostBefore ? hostBefore.fgPid : null,
        fgPidAfter: null,
        cursorBefore: hostBefore ? { x: hostBefore.cursorX, y: hostBefore.cursorY } : null,
        cursorAfter: null
      });
      if (!preAudit.ok) {
        this.onClientMessage(this._errorResponse(
          msg.id, -32004, RESULT_CLASSIFICATIONS.ERROR, preAudit.errorCode, preAudit.detail,
          { phase: 'pre_exec', driverInvoked: false, auditRequestId }
        ));
        return;
      }

      let upstreamResp;
      try {
        upstreamResp = await this._sendUpstream(msg, this.upstreamTimeoutMs, {
          isInternal: false,
          auditRequestId,
          method: toolName
        });
      } catch (err) {
        const hostAfterErr = this.probeHostStateFn();
        const san = sanitizeErrorCodeAndDetail(err);
        const termAudit = this.writeAuditRecord({
          phase: 'terminal_error',
          auditRequestId,
          operation: `tools/call:${toolName}`,
          tool: toolName,
          targetProcessIdentity: verifiedIdentity,
          targetWindowHandle: args.window_id ?? null,
          policyDecision: 'ALLOW',
          resultClassification: RESULT_CLASSIFICATIONS.OUTCOME_UNKNOWN,
          errorCode: san.errorCode,
          errorDetail: san.detail,
          verificationEvidenceRef: args.screenshot_out_file || null,
          fgPidBefore: hostBefore ? hostBefore.fgPid : null,
          fgPidAfter: hostAfterErr ? hostAfterErr.fgPid : null,
          cursorBefore: hostBefore ? { x: hostBefore.cursorX, y: hostBefore.cursorY } : null,
          cursorAfter: hostAfterErr ? { x: hostAfterErr.cursorX, y: hostAfterErr.cursorY } : null
        });
        if (!termAudit.ok) {
          const deg = this._enterAuditDegraded({
            auditRequestId,
            tool: toolName,
            failedAtUtc: new Date().toISOString(),
            originalClassification: RESULT_CLASSIFICATIONS.OUTCOME_UNKNOWN,
            upstreamError: san.errorCode,
            detail: termAudit.detail
          });
          this.onClientMessage(this._errorResponse(
            msg.id,
            -32006,
            RESULT_CLASSIFICATIONS.OUTCOME_UNKNOWN,
            'POST_AUDIT_WRITE_FAILED',
            `Upstream failed (${san.errorCode}) and terminal audit write failed (${termAudit.detail}); proxy entered ${deg.state}.`,
            {
              phase: 'terminal_error',
              driverInvoked: true,
              auditDegraded: true,
              auditDegradedState: deg.state,
              auditRequestId
            }
          ));
          return;
        }
        this.onClientMessage(this._errorResponse(
          msg.id,
          -32005,
          RESULT_CLASSIFICATIONS.OUTCOME_UNKNOWN,
          san.errorCode,
          san.detail,
          { driverInvoked: true, auditRequestId }
        ));
        return;
      }

      const hostAfter = this.probeHostStateFn();
      const postScreenshot = (toolName === 'get_window_state' && args.screenshot_out_file)
        ? snapshotFileEvidence(args.screenshot_out_file, this.evidenceFs)
        : null;

      if (toolName === 'list_windows' && upstreamResp && upstreamResp.result) {
        const wins = parseWindowsFromToolResult(upstreamResp.result);
        this._updateWindowCache(wins);
        if (this.mode === 'background-only') {
          const allowedWins = wins.filter((w) => this._isAllowedWindowRecord({
            pid: w.pid,
            window_id: w.window_id ?? w.id,
            app: w.app_name || w.app || w.process_name || '',
            title: w.title || ''
          }));
          if (upstreamResp.result.structuredContent && Array.isArray(upstreamResp.result.structuredContent.windows)) {
            upstreamResp.result.structuredContent.windows = allowedWins;
          }
          if (Array.isArray(upstreamResp.result.content)) {
            upstreamResp.result.content = [{
              type: 'text',
              text: allowedWins.length === 0
                ? '0 Governance V2 windows found.'
                : allowedWins.map((w) => `- ${w.app_name || w.app} (pid ${w.pid}) "${w.title}" [window_id: ${w.window_id ?? w.id}]`).join('\n')
            }];
          }
        }
      } else if (toolName === 'get_window_state' && upstreamResp && upstreamResp.result) {
        indexTokensFromWindowStateResult(upstreamResp.result, this.tokenLabelCache);
      }

      const classification = classifyToolResult(toolName, args, upstreamResp, {
        preScreenshot,
        postScreenshot,
        fsOps: this.evidenceFs
      });
      const hasErr = classification === RESULT_CLASSIFICATIONS.ERROR;
      const postAudit = this.writeAuditRecord({
        phase: 'post_exec',
        auditRequestId,
        operation: `tools/call:${toolName}`,
        tool: toolName,
        targetProcessIdentity: verifiedIdentity,
        targetWindowHandle: args.window_id ?? null,
        policyDecision: 'ALLOW',
        resultClassification: classification,
        errorCode: hasErr ? (upstreamResp.error?.message || 'UPSTREAM_TOOL_ERROR') : null,
        verificationEvidenceRef: args.screenshot_out_file || null,
        fgPidBefore: hostBefore ? hostBefore.fgPid : null,
        fgPidAfter: hostAfter ? hostAfter.fgPid : null,
        cursorBefore: hostBefore ? { x: hostBefore.cursorX, y: hostBefore.cursorY } : null,
        cursorAfter: hostAfter ? { x: hostAfter.cursorX, y: hostAfter.cursorY } : null
      });
      if (!postAudit.ok) {
        const deg = this._enterAuditDegraded({
          auditRequestId,
          tool: toolName,
          failedAtUtc: new Date().toISOString(),
          originalClassification: classification,
          detail: postAudit.detail
        });
        this.onClientMessage(this._errorResponse(
          msg.id,
          -32006,
          RESULT_CLASSIFICATIONS.OUTCOME_UNKNOWN,
          'POST_AUDIT_WRITE_FAILED',
          `Driver operation may have already executed, and post-execution audit persistence failed (${postAudit.detail}); proxy entered ${deg.state}.`,
          {
            phase: 'post_exec',
            driverInvoked: true,
            auditDegraded: true,
            auditDegradedState: deg.state,
            auditRequestId
          }
        ));
        return;
      }

      this.onClientMessage(upstreamResp);
      return;
    }

    let upstreamResp;
    try {
      upstreamResp = await this._sendUpstream(msg, this.upstreamTimeoutMs, {
        isInternal: false,
        method: msg.method || null
      });
    } catch (err) {
      const san = sanitizeErrorCodeAndDetail(err);
      this.onClientMessage(this._errorResponse(
        msg.id, -32005, RESULT_CLASSIFICATIONS.OUTCOME_UNKNOWN, san.errorCode, san.detail
      ));
      return;
    }
    if (msg.method === 'tools/list' && upstreamResp && upstreamResp.result && Array.isArray(upstreamResp.result.tools)) {
      const allowedSet = this._allowedToolsSet();
      upstreamResp.result.tools = upstreamResp.result.tools.filter((t) => allowedSet.has(t.name));
    }
    this.onClientMessage(upstreamResp);
  }
}

function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.recoverAuditDegraded) {
    const res = runOperationalAuditRecovery({ auditLog: opts.auditLog });
    process.stdout.write(JSON.stringify(res) + '\n');
    process.exit(res.ok ? 0 : 1);
  }
  const proxy = new GovernanceCuaProxy(opts);
  proxy.start();

  let inBuf = '';
  process.stdin.on('data', (chunk) => {
    inBuf += chunk.toString('utf8');
    let idx;
    while ((idx = inBuf.indexOf('\n')) >= 0) {
      const line = inBuf.slice(0, idx).trim();
      inBuf = inBuf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      proxy.handleClientMessage(msg).catch((err) => {
        if (msg.id !== undefined) {
          proxy.onClientMessage({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32603, message: err.message }
          });
        }
      });
    }
  });

  const shutdown = () => {
    proxy.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  runCli();
}

module.exports = {
  GovernanceCuaProxy,
  READONLY_TOOLS,
  RESTRICTED_INTERACTION_TOOLS,
  BACKGROUND_ONLY_TOOLS,
  RESULT_CLASSIFICATIONS,
  AUDIT_DEGRADED_STATES,
  RECOVERY_STATUSES,
  MAX_CORRUPT_MARKER_BYTES,
  appendAndSyncRecord,
  classifyToolResult,
  findUnresolvedAuditPreExecs,
  getIncidentFilePath,
  runOperationalAuditRecovery,
  parseCliArgs,
  parseWindowsFromToolResult,
  isPathInsideDir
};
