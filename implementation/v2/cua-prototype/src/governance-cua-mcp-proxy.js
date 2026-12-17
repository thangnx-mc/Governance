'use strict';

const { spawn } = require('node:child_process');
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

function normalizeProcessName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\.exe$/i, '');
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

function parseCliArgs(argv) {
  const opts = {
    mode: 'readonly',
    allowProcesses: ['GovernanceV2Desktop'],
    allowTitlePrefixes: ['Governance V2'],
    driverPath: process.env.CUA_DRIVER_BINARY ||
      path.join(process.env.LOCALAPPDATA || '', 'Governance', 'cua-prototype', 'bin', 'v0.76.7', 'cua-driver.exe'),
    driverHome: process.env.CUA_DRIVER_RS_HOME ||
      path.join(process.env.LOCALAPPDATA || '', 'Governance', 'cua-prototype', 'home'),
    policyFile: null,
    auditLog: null
  };

  const customProcs = [];
  const customPrefixes = [];

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--mode' && argv[i + 1]) {
      opts.mode = argv[++i];
    } else if (a === '--allow-process' && argv[i + 1]) {
      customProcs.push(argv[++i]);
    } else if (a === '--allow-title-prefix' && argv[i + 1]) {
      customPrefixes.push(argv[++i]);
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
  if (!['readonly', 'restricted'].includes(opts.mode)) {
    throw new Error(`Unsupported proxy mode: ${opts.mode}`);
  }
  if (!opts.policyFile) {
    const policyName = opts.mode === 'readonly'
      ? 'governance-v2-readonly.yaml'
      : 'governance-v2-restricted.yaml';
    opts.policyFile = path.resolve(__dirname, '..', 'policies', policyName);
  }
  return opts;
}

class GovernanceCuaProxy {
  constructor(options) {
    this.mode = options.mode || 'readonly';
    this.allowProcesses = new Set((options.allowProcesses || ['GovernanceV2Desktop']).map(normalizeProcessName));
    this.allowTitlePrefixes = (options.allowTitlePrefixes || ['Governance V2']).map((s) => String(s));
    this.driverPath = options.driverPath;
    this.driverHome = options.driverHome;
    this.policyFile = options.policyFile;
    this.auditLog = options.auditLog || null;
    this.spawnFn = options.spawnFn || spawn;
    this.child = null;
    this.pending = new Map();
    this.internalIdCounter = 900000;
    this.windowCache = new Map(); // key: `${pid}:${window_id}` -> window metadata
    this.pidCache = new Map(); // key: pid -> Set(appName)
    this.stdoutBuf = '';
    this.onClientMessage = options.onClientMessage || ((msg) => {
      process.stdout.write(JSON.stringify(msg) + '\n');
    });
  }

  audit(entry) {
    if (!this.auditLog) return;
    try {
      fs.mkdirSync(path.dirname(this.auditLog), { recursive: true });
      fs.appendFileSync(this.auditLog, JSON.stringify({
        ts: new Date().toISOString(),
        mode: this.mode,
        ...entry
      }) + '\n', 'utf8');
    } catch {
      // Never crash proxy on audit append failure
    }
  }

  start() {
    if (this.child) return;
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
      this.audit({ event: 'upstream_stderr', line: chunk.toString('utf8').trim().slice(0, 400) });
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
      const appName = w.app || w.app_name || w.process_name || w.executable || '';
      const title = w.title || '';
      if (Number.isFinite(pid)) {
        if (!this.pidCache.has(pid)) this.pidCache.set(pid, new Set());
        if (appName) this.pidCache.get(pid).add(appName);
        if (wid !== undefined && wid !== null) {
          this.windowCache.set(`${pid}:${String(wid)}`, { pid, window_id: wid, app: appName, title });
        }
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

  async _validateTargetArgs(toolName, args) {
    const scope = String(args.scope || '').toLowerCase();
    if (scope === 'desktop' || scope === 'global') {
      return { ok: false, reason: 'DESKTOP_SCOPE_FORBIDDEN', detail: 'Desktop-wide pointer/keyboard scope is disallowed.' };
    }

    if (toolName === 'run_steps' && Array.isArray(args.steps)) {
      const allowedSet = this.mode === 'readonly' ? READONLY_TOOLS : RESTRICTED_INTERACTION_TOOLS;
      for (const step of args.steps) {
        if (!step || !allowedSet.has(step.tool)) {
          return { ok: false, reason: 'STEP_TOOL_FORBIDDEN', detail: `Nested step tool '${step && step.tool}' is not allowed in ${this.mode} mode.` };
        }
        if (step.args) {
          const stepScope = String(step.args.scope || '').toLowerCase();
          if (stepScope === 'desktop' || stepScope === 'global') {
            return { ok: false, reason: 'DESKTOP_SCOPE_FORBIDDEN', detail: 'Desktop-wide scope in run_steps is forbidden.' };
          }
        }
      }
    }

    const pid = args.pid !== undefined ? Number(args.pid) : null;
    const wid = args.window_id !== undefined ? args.window_id : null;
    if (!Number.isFinite(pid)) {
      return { ok: false, reason: 'MISSING_TARGET_PID', detail: `Tool '${toolName}' requires an explicit allowlisted pid.` };
    }

    let rec = wid !== null ? this.windowCache.get(`${pid}:${String(wid)}`) : null;
    if (!rec) {
      await this._refreshWindows();
      if (wid !== null) {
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
      return { ok: false, reason: 'TARGET_WINDOW_NOT_FOUND', detail: `No active window found for pid=${pid} window_id=${wid}` };
    }
    if (!this._isAllowedWindowRecord(rec)) {
      return {
        ok: false,
        reason: 'TARGET_OUT_OF_ALLOWLIST',
        detail: `Target app='${rec.app}' title='${rec.title}' (pid=${pid}) is outside the Governance V2 allowlist.`
      };
    }
    return { ok: true, target: rec };
  }

  _refusalResponse(id, reason, detail, extra = {}) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32003,
        message: `REFUSED [${reason}]: ${detail}`,
        data: { status: 'REFUSED', reason, detail, ...extra }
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
      const allowedSet = this.mode === 'readonly' ? READONLY_TOOLS : RESTRICTED_INTERACTION_TOOLS;

      if (!allowedSet.has(toolName)) {
        const reason = this.mode === 'readonly' ? 'READONLY_MODE_POLICY' : 'TOOL_NOT_ALLOWLISTED';
        const detail = `Tool '${toolName}' is refused under mode='${this.mode}'.`;
        this.audit({ event: 'tool_call', tool: toolName, pid: args.pid ?? null, window_id: args.window_id ?? null, decision: 'REFUSE', reason });
        this.onClientMessage(this._refusalResponse(msg.id, reason, detail, { tool: toolName }));
        return;
      }

      if (WINDOW_TARGETED_TOOLS.has(toolName)) {
        const check = await this._validateTargetArgs(toolName, args);
        if (!check.ok) {
          this.audit({ event: 'tool_call', tool: toolName, pid: args.pid ?? null, window_id: args.window_id ?? null, decision: 'REFUSE', reason: check.reason });
          this.onClientMessage(this._refusalResponse(msg.id, check.reason, check.detail, { tool: toolName, pid: args.pid ?? null }));
          return;
        }
      }

      const upstreamResp = await this._sendUpstream(msg);
      if (toolName === 'list_windows' && upstreamResp && upstreamResp.result) {
        this._updateWindowCache(parseWindowsFromToolResult(upstreamResp.result));
      }
      this.audit({
        event: 'tool_call',
        tool: toolName,
        pid: args.pid ?? null,
        window_id: args.window_id ?? null,
        decision: 'ALLOW',
        hasError: Boolean(upstreamResp && (upstreamResp.error || (upstreamResp.result && upstreamResp.result.isError)))
      });
      this.onClientMessage(upstreamResp);
      return;
    }

    const upstreamResp = await this._sendUpstream(msg);
    if (msg.method === 'tools/list' && upstreamResp && upstreamResp.result && Array.isArray(upstreamResp.result.tools)) {
      const allowedSet = this.mode === 'readonly' ? READONLY_TOOLS : RESTRICTED_INTERACTION_TOOLS;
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
  parseCliArgs,
  parseWindowsFromToolResult
};
