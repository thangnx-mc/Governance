'use strict';

const { spawn, execFileSync } = require('node:child_process');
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
  ERROR: 'ERROR'
});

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

function classifyToolResult(toolName, args, upstreamResp, fsOps = fs) {
  if (!upstreamResp || upstreamResp.error || (upstreamResp.result && upstreamResp.result.isError)) {
    return RESULT_CLASSIFICATIONS.ERROR;
  }

  const text = Array.isArray(upstreamResp.result?.content)
    ? upstreamResp.result.content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n')
    : '';
  const sc = upstreamResp.result?.structuredContent || {};

  if (text.includes('"unverifiable"') || sc.effect === 'unverifiable' || sc.status === 'unknown') {
    return RESULT_CLASSIFICATIONS.UNVERIFIABLE;
  }

  if (MUTATING_INTERACTION_TOOLS.has(toolName)) {
    // Mutating actions alone only prove command acceptance; independent read-back is required for CONFIRMED.
    return RESULT_CLASSIFICATIONS.COMMAND_ACCEPTED;
  }

  if (toolName === 'get_window_state' && args && args.screenshot_out_file) {
    try {
      const st = fsOps.statSync(args.screenshot_out_file);
      return st && st.size > 0 ? RESULT_CLASSIFICATIONS.CONFIRMED : RESULT_CLASSIFICATIONS.UNVERIFIABLE;
    } catch {
      return RESULT_CLASSIFICATIONS.UNVERIFIABLE;
    }
  }

  if (toolName === 'verify_state') {
    if (sc.matched === true || sc.verified === true || text.toLowerCase().includes('verified')) {
      return RESULT_CLASSIFICATIONS.CONFIRMED;
    }
    return RESULT_CLASSIFICATIONS.UNVERIFIABLE;
  }

  return RESULT_CLASSIFICATIONS.CONFIRMED;
}

function parseCliArgs(argv) {
  const opts = {
    mode: 'readonly',
    allowProcesses: ['GovernanceV2Desktop'],
    allowTitlePrefixes: ['Governance V2'],
    allowExecutables: [],
    allowScreenshotDir: null,
    probeHostState: false,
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

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--mode' && argv[i + 1]) {
      opts.mode = argv[++i];
    } else if (a === '--allow-process' && argv[i + 1]) {
      customProcs.push(argv[++i]);
    } else if (a === '--allow-title-prefix' && argv[i + 1]) {
      customPrefixes.push(argv[++i]);
    } else if (a === '--allow-executable' && argv[i + 1]) {
      customExes.push(argv[++i]);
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

class GovernanceCuaProxy {
  constructor(options) {
    this.mode = options.mode || 'readonly';
    this.allowProcesses = new Set((options.allowProcesses || ['GovernanceV2Desktop']).map(normalizeProcessName));
    this.allowTitlePrefixes = (options.allowTitlePrefixes || ['Governance V2']).map((s) => String(s));
    this.allowExecutables = new Set((options.allowExecutables || []).map(canonicalizeWindowsPath).filter(Boolean));
    this.allowScreenshotDir = options.allowScreenshotDir ? path.resolve(options.allowScreenshotDir) : null;
    this.probeHostState = Boolean(options.probeHostState);
    this.driverPath = options.driverPath;
    this.driverHome = options.driverHome;
    this.policyFile = options.policyFile;
    this.auditLog = options.auditLog || null;
    this.auditFs = options.auditFs || fs;
    this.spawnFn = options.spawnFn || spawn;
    this.inspectProcessFn = options.inspectProcessFn || defaultInspectProcessIdentity;
    this.probeHostStateFn = options.probeHostStateFn || (this.probeHostState ? defaultProbeHostState : () => null);
    this.child = null;
    this.pending = new Map();
    this.internalIdCounter = 900000;
    this.windowCache = new Map();
    this.processIdentityCache = new Map();
    this.tokenLabelCache = new Map();
    this.auditInitialized = false;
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

  validateAuditWritable() {
    if (!this.auditLog) return { ok: true };
    if (typeof this.auditLog !== 'string' || !this.auditLog.trim() || this.auditLog.includes('\0')) {
      return { ok: false, errorCode: 'AUDIT_WRITE_FAILED', detail: 'Invalid audit log path.' };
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
    if (!this.auditLog) return { ok: true };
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

  start() {
    if (this.child) return;
    if (this.auditLog) {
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
      // Non-recursive diagnostic logging: ignore write failures on stderr diagnostics
      try {
        this.writeAuditRecord({
          operation: 'driver_stderr',
          tool: null,
          policyDecision: 'INFO',
          resultClassification: 'INFO',
          errorCode: null,
          detail: chunk.toString('utf8').trim().slice(0, 300)
        });
      } catch {
        // never recurse
      }
    });
    this.child.on('exit', (code, signal) => {
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`Upstream cua-driver exited (code=${code}, signal=${signal})`));
        this.pending.delete(id);
      }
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
        continue;
      }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      } else {
        this.onClientMessage(msg);
      }
    }
  }

  _sendUpstream(msg, timeoutMs = 15000) {
    if (!this.child) {
      throw new Error('Upstream driver not started');
    }
    if (msg.id === undefined) {
      this.child.stdin.write(JSON.stringify(msg) + '\n');
      return Promise.resolve(null);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(msg.id);
        reject(new Error(`Upstream timeout for ${msg.method || 'request'} id=${msg.id}`));
      }, timeoutMs);
      this.pending.set(msg.id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify(msg) + '\n');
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
    }, 10000);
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

  _auditErrorResponse(id, detail) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32004,
        message: `ERROR [AUDIT_WRITE_FAILED]: ${detail}`,
        data: { status: RESULT_CLASSIFICATIONS.ERROR, reason: 'AUDIT_WRITE_FAILED', detail }
      }
    };
  }

  async handleClientMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.id === undefined) {
      await this._sendUpstream(msg);
      return;
    }

    if (msg.method === 'tools/call') {
      const toolName = msg.params && msg.params.name;
      const args = (msg.params && msg.params.arguments) || {};
      const allowedSet = this._allowedToolsSet();

      if (!allowedSet.has(toolName)) {
        const reason = this.mode === 'readonly'
          ? 'READONLY_MODE_POLICY'
          : (this.mode === 'background-only' && FOREGROUND_ACTIVATION_TOOLS.has(toolName))
            ? 'FOREGROUND_ACTIVATION_FORBIDDEN'
            : 'TOOL_NOT_ALLOWLISTED';
        const detail = `Tool '${toolName}' is refused under mode='${this.mode}'.`;
        this.writeAuditRecord({
          phase: 'refused',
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
        this.onClientMessage(this._refusalResponse(msg.id, reason, detail, { tool: toolName }));
        return;
      }

      let verifiedIdentity = null;
      if (WINDOW_TARGETED_TOOLS.has(toolName)) {
        const check = await this._validateTargetArgs(toolName, args);
        verifiedIdentity = check.identity || null;
        if (!check.ok) {
          this.writeAuditRecord({
            phase: 'refused',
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
          this.onClientMessage(this._refusalResponse(msg.id, check.reason, check.detail, { tool: toolName, pid: args.pid ?? null }));
          return;
        }
      }

      // Fail-closed mandatory pre-execution audit check BEFORE sending any allowed call to driver
      const hostBefore = this.probeHostStateFn();
      const preAudit = this.writeAuditRecord({
        phase: 'pre_exec',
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
        this.onClientMessage(this._auditErrorResponse(msg.id, preAudit.detail));
        return;
      }

      const upstreamResp = await this._sendUpstream(msg);
      const hostAfter = this.probeHostStateFn();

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

      const classification = classifyToolResult(toolName, args, upstreamResp);
      const hasErr = classification === RESULT_CLASSIFICATIONS.ERROR;
      const postAudit = this.writeAuditRecord({
        phase: 'post_exec',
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
        this.onClientMessage(this._auditErrorResponse(msg.id, postAudit.detail));
        return;
      }

      this.onClientMessage(upstreamResp);
      return;
    }

    const upstreamResp = await this._sendUpstream(msg);
    if (msg.method === 'tools/list' && upstreamResp && upstreamResp.result && Array.isArray(upstreamResp.result.tools)) {
      const allowedSet = this._allowedToolsSet();
      upstreamResp.result.tools = upstreamResp.result.tools.filter((t) => allowedSet.has(t.name));
    }
    this.onClientMessage(upstreamResp);
  }
}

function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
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
  classifyToolResult,
  parseCliArgs,
  parseWindowsFromToolResult,
  isPathInsideDir
};
