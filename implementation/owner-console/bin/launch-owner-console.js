#!/usr/bin/env node
// Governance Transitional Windows Launcher (GOV-P2-3.4).
// 1. Validates installation paths, app-manifest version, Node.js runtime, and Microsoft Edge Stable.
// 2. Enforces cross-process single-instance coordination via .launcher.coord.lock & .launcher.lock.
// 3. Reuses verified active Owner Console backend and focuses/restores existing Governance window.
// 4. Starts Owner Console BFF (src/server.js) with windowsHide: true and zero secrets in CLI args/env.
// 5. Reads single-use bootstrap code strictly over the CurrentUser-ACL Windows Named Pipe.
// 6. Opens Microsoft Edge App Mode with clean URL (no address bar, no tabs, no URL secrets).
// 7. Maintains explicit process ownership and never terminates Broker, pre-existing Edge, or unrelated Node.js.

const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const winInspect = require('../src/windows-inspect');
const { redactString } = require('../src/sanitize');

const DEFAULT_EDGE_EXE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const LAUNCHER_LOCK_FILE = '.launcher.lock';
const LAUNCHER_COORD_LOCK_FILE = '.launcher.coord.lock';
const READY_SIGNAL_PREFIX = 'GOVERNANCE_LAUNCHER_READY ';
const SPAWNED_SIGNAL_PREFIX = 'GOVERNANCE_LAUNCHER_SPAWNED ';
const CANCEL_ACK_PREFIX = 'GOVERNANCE_LAUNCHER_CANCEL_ACK ';
const CANCEL_SIGNAL_LINE = 'GOVERNANCE_LAUNCHER_CANCEL';
const DEFAULT_CANCEL_TIMEOUT_MS = 10000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeWinPath(p) {
  return typeof p === 'string' ? path.resolve(p).toLowerCase() : '';
}

function getDefaultRuntimeDir() {
  if (typeof process.env.GOVERNANCE_RUNTIME_DIR === 'string' && process.env.GOVERNANCE_RUNTIME_DIR.trim()) {
    return path.resolve(process.env.GOVERNANCE_RUNTIME_DIR.trim());
  }
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'Governance', 'owner-console');
}

function getDefaultInstallRoot() {
  return path.resolve(__dirname, '..', '..', '..');
}

function parseMajorVersion(verStr) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(verStr || '').trim());
  return m ? Number(m[1]) : null;
}

function validateInstallation(options = {}) {
  const installRoot = path.resolve(options.installRoot || getDefaultInstallRoot());
  const manifestPath = path.resolve(
    options.manifestPath || path.join(installRoot, 'implementation', 'owner-console', 'app-manifest.json')
  );

  if (!fs.existsSync(installRoot) || !fs.existsSync(manifestPath)) {
    return {
      ok: false,
      code: 'INVALID_INSTALLATION_PATH',
      error: `Governance installation files are missing at ${installRoot}.`,
      recovery: 'Re-run install-governance.ps1 or verify the Governance installation directory.',
    };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return {
      ok: false,
      code: 'INVALID_APP_MANIFEST',
      error: 'Governance app-manifest.json is corrupt or unreadable.',
      recovery: 'Restore app-manifest.json from the Governance release package.',
    };
  }

  const version = typeof manifest.version === 'string' ? manifest.version.trim() : '';
  if (!/^\d+\.\d+\.\d+/.test(version)) {
    return {
      ok: false,
      code: 'INVALID_APP_VERSION',
      error: `Invalid application version in app-manifest.json: '${version}'.`,
      recovery: 'Reinstall Governance from a verified release package.',
    };
  }
  if (typeof options.expectedVersion === 'string' && options.expectedVersion.trim() !== version) {
    return {
      ok: false,
      code: 'APP_VERSION_MISMATCH',
      error: `Installed Governance version (${version}) does not match expected version (${options.expectedVersion}).`,
      recovery: 'Run install-governance.ps1 to upgrade the installation.',
    };
  }

  const requiredFiles = Array.isArray(manifest.requiredFiles) ? manifest.requiredFiles : [];
  for (const rel of requiredFiles) {
    const abs = path.resolve(installRoot, rel);
    if (!fs.existsSync(abs)) {
      return {
        ok: false,
        code: 'INVALID_INSTALLATION_PATH',
        error: `Required Governance file missing: ${rel}`,
        recovery: 'Re-run install-governance.ps1 to repair missing application files.',
      };
    }
  }

  return {
    ok: true,
    installRoot,
    version,
    minNodeMajor: Number.isInteger(manifest.minNodeMajor) ? manifest.minNodeMajor : 20,
    serverPath: path.resolve(installRoot, 'implementation', 'owner-console', 'src', 'server.js'),
  };
}

function checkNodeDependency(minNodeMajor = 20, options = {}) {
  const nodeExecutable = typeof options.nodeExecutable === 'string'
    ? options.nodeExecutable
    : process.execPath;
  const existsFn = typeof options.existsFn === 'function' ? options.existsFn : fs.existsSync;

  if (!nodeExecutable || !existsFn(nodeExecutable)) {
    return {
      ok: false,
      code: 'NODE_UNAVAILABLE',
      error: 'Node.js runtime executable was not found.',
      recovery: `Install Node.js v${minNodeMajor}+ (LTS) from https://nodejs.org/ and retry launching Governance.`,
    };
  }

  const nodeVersion = typeof options.nodeVersion === 'string' ? options.nodeVersion : process.versions.node;
  const major = parseMajorVersion(nodeVersion);
  if (major === null || major < minNodeMajor) {
    return {
      ok: false,
      code: 'NODE_VERSION_UNSUPPORTED',
      error: `Node.js v${nodeVersion || 'unknown'} is unsupported; Governance requires Node.js v${minNodeMajor}+.`,
      recovery: `Upgrade Node.js to v${minNodeMajor}+ and retry launching Governance.`,
    };
  }

  return { ok: true, nodeExecutable, nodeVersion };
}

function queryEdgePathFromRegistry() {
  if (process.platform !== 'win32') return null;
  const keys = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\msedge.exe',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\msedge.exe',
  ];
  for (const key of keys) {
    try {
      const out = execFileSync('reg.exe', ['query', key, '/ve'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 3000,
      });
      const m = /\(Default\)\s+REG_\w+\s+(.+)$/im.exec(String(out || ''));
      if (m && m[1].trim()) return m[1].trim().replace(/^"|"$/g, '');
    } catch {}
  }
  return null;
}

function discoverEdgeExecutable(options = {}) {
  const existsFn = typeof options.existsFn === 'function' ? options.existsFn : fs.existsSync;
  if (typeof options.edgeExecutable === 'string' && options.edgeExecutable.trim()) {
    const explicit = options.edgeExecutable.trim();
    if (existsFn(explicit)) {
      return { ok: true, edgeExecutable: explicit, source: 'explicit' };
    }
    return {
      ok: false,
      code: 'EDGE_NOT_FOUND',
      error: `Configured Microsoft Edge executable was not found at ${explicit}.`,
      recovery: 'Install or repair Microsoft Edge Stable and retry launching Governance.',
    };
  }

  const candidates = [];
  const regEdge = typeof options.queryEdgeRegistryFn === 'function'
    ? options.queryEdgeRegistryFn()
    : queryEdgePathFromRegistry();
  if (regEdge) candidates.push({ path: regEdge, source: 'registry' });

  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  candidates.push(
    { path: path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), source: 'ProgramFiles(x86)' },
    { path: path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), source: 'ProgramFiles' },
    { path: path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), source: 'LocalAppData' },
    { path: DEFAULT_EDGE_EXE, source: 'default' }
  );

  for (const c of candidates) {
    if (c.path && existsFn(c.path)) {
      return { ok: true, edgeExecutable: c.path, source: c.source };
    }
  }

  return {
    ok: false,
    code: 'EDGE_NOT_FOUND',
    error: 'Microsoft Edge Stable (msedge.exe) was not found on this machine.',
    recovery: 'Install Microsoft Edge Stable from https://www.microsoft.com/edge and retry launching Governance.',
  };
}

function readBootstrapFromPipe(pipePath, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(pipePath);
    let raw = '';
    const timer = setTimeout(() => {
      try { sock.destroy(); } catch {}
      reject(new Error('Timed out reading bootstrap code from Named Pipe.'));
    }, timeoutMs);
    sock.setEncoding('utf8');
    sock.on('data', (c) => {
      raw += c;
      if (raw.includes('\n')) sock.end();
    });
    sock.on('end', () => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(raw.trim());
        if (!parsed || parsed.ok !== true || typeof parsed.code !== 'string') {
          reject(new Error(parsed?.error || 'Named Pipe did not issue a valid bootstrap code.'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new Error('Invalid JSON received from Named Pipe.'));
      }
    });
    sock.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function armLaunchUnlockOnPipe(pipePath, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(pipePath);
    let raw = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch {}
      reject(new Error('Timed out arming launch unlock on Named Pipe.'));
    }, timeoutMs);
    sock.setEncoding('utf8');
    sock.on('connect', () => {
      sock.write(`${JSON.stringify({ action: 'arm_launch_unlock' })}\n`);
    });
    sock.on('data', (c) => {
      raw += c;
      if (raw.includes('\n')) sock.end();
    });
    sock.on('end', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(raw.trim());
        if (!parsed || parsed.ok !== true || parsed.armed !== true) {
          reject(new Error(parsed?.error || 'Named Pipe refused to arm launch unlock.'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new Error('Invalid JSON received from Named Pipe while arming launch unlock.'));
      }
    });
    sock.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

function defaultOpenEdgeApp(url, edgeExe = DEFAULT_EDGE_EXE) {
  if (!edgeExe || !fs.existsSync(edgeExe)) {
    throw new Error('Microsoft Edge Stable (msedge.exe) is unavailable.');
  }
  const child = spawn(edgeExe, [`--app=${url}`, '--window-size=1280,840'], {
    detached: true,
    windowsHide: false,
    stdio: 'ignore',
  });
  child.unref();
  return { mode: 'edge-app', pid: child.pid, url, edgeExe };
}

function defaultFocusWindow(browserPid) {
  if (process.platform !== 'win32' || !Number.isInteger(browserPid) || browserPid <= 0) {
    return false;
  }
  const ps = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public class GovWinFocus {',
    '  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);',
    '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
    '}',
    '"@',
    `$p = Get-Process -Id ${browserPid} -ErrorAction SilentlyContinue`,
    'if ($p -and $p.MainWindowHandle -ne [IntPtr]::Zero) {',
    '  [void][GovWinFocus]::ShowWindowAsync($p.MainWindowHandle, 9)',
    '  [void][GovWinFocus]::SetForegroundWindow($p.MainWindowHandle)',
    '  Write-Output "FOCUSED"',
    '} else { Write-Output "NO_WINDOW" }',
  ].join('\n');
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
    }).trim();
    return out === 'FOCUSED';
  } catch {
    return false;
  }
}

function defaultShowNativeDialog(code, url) {
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '$raw = [Console]::In.ReadToEnd()',
    '$data = $raw | ConvertFrom-Json',
    '$form = New-Object System.Windows.Forms.Form',
    '$form.Text = "Governance Owner Console - Bootstrap Code"',
    '$form.Size = New-Object System.Drawing.Size(440, 200)',
    '$form.StartPosition = "CenterScreen"',
    '$form.TopMost = $true',
    '$lbl = New-Object System.Windows.Forms.Label',
    '$lbl.Location = New-Object System.Drawing.Point(16, 16)',
    '$lbl.Size = New-Object System.Drawing.Size(390, 42)',
    '$lbl.Text = "Enter this single-use bootstrap code in Owner Console (" + $data.url + "). Expires in 60 seconds:"',
    '$form.Controls.Add($lbl)',
    '$tb = New-Object System.Windows.Forms.TextBox',
    '$tb.Location = New-Object System.Drawing.Point(16, 66)',
    '$tb.Size = New-Object System.Drawing.Size(390, 26)',
    '$tb.ReadOnly = $true',
    '$tb.Text = $data.code',
    '$form.Controls.Add($tb)',
    '$btnCopy = New-Object System.Windows.Forms.Button',
    '$btnCopy.Location = New-Object System.Drawing.Point(16, 108)',
    '$btnCopy.Size = New-Object System.Drawing.Size(120, 32)',
    '$btnCopy.Text = "Copy Code"',
    '$btnCopy.Add_Click({ [System.Windows.Forms.Clipboard]::SetText($tb.Text) })',
    '$form.Controls.Add($btnCopy)',
    '$btnOk = New-Object System.Windows.Forms.Button',
    '$btnOk.Location = New-Object System.Drawing.Point(286, 108)',
    '$btnOk.Size = New-Object System.Drawing.Size(120, 32)',
    '$btnOk.Text = "Close"',
    '$btnOk.Add_Click({ $form.Close() })',
    '$form.Controls.Add($btnOk)',
    '[void]$form.ShowDialog()',
  ].join('\n');

  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript], {
    windowsHide: true,
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  child.stdin.write(JSON.stringify({ code, url }));
  child.stdin.end();
  return child;
}

function showNativeErrorDialog(title, message) {
  if (process.platform !== 'win32') return null;
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$raw = [Console]::In.ReadToEnd()',
    '$data = $raw | ConvertFrom-Json',
    '[void][System.Windows.Forms.MessageBox]::Show($data.message, $data.title, [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error)',
  ].join('\n');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript], {
    windowsHide: true,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  child.stdin.write(JSON.stringify({
    title: String(title || 'Governance Launcher Error'),
    message: redactString(String(message || 'Startup failed.')),
  }));
  child.stdin.end();
  return child;
}

function commandLineMatchesScript(commandLine, expectedScriptPath) {
  if (typeof commandLine !== 'string' || !commandLine.trim()) return false;
  const tokens = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < commandLine.length; i += 1) {
    const ch = commandLine[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && /\s/.test(ch)) {
      if (cur.length > 0) { tokens.push(cur); cur = ''; }
    } else cur += ch;
  }
  if (cur.length > 0) tokens.push(cur);
  const expected = normalizeWinPath(expectedScriptPath);
  for (let i = 1; i < tokens.length; i += 1) {
    const arg = tokens[i];
    if (!arg || arg.startsWith('-')) continue;
    if (normalizeWinPath(arg) === expected) return true;
  }
  return false;
}

function isVerifiedServerProcess(proc, expectedLock, serverPath, currentSid, expectedNodeExe = process.execPath) {
  if (!proc || proc.status !== 'FOUND' || !proc.exists) return { ok: false, reason: 'NOT_FOUND' };
  if (expectedLock && Number.isInteger(expectedLock.serverPid) && proc.pid !== expectedLock.serverPid) {
    return { ok: false, reason: 'PID_MISMATCH' };
  }
  if (
    typeof proc.name !== 'string' || !proc.name.trim() ||
    typeof proc.executablePath !== 'string' || !proc.executablePath.trim() ||
    typeof proc.commandLine !== 'string' || !proc.commandLine.trim() ||
    typeof proc.ownerSid !== 'string' || !proc.ownerSid.trim() ||
    typeof proc.creationDate !== 'string' || !Number.isFinite(Date.parse(proc.creationDate)) ||
    typeof currentSid !== 'string' || !currentSid.trim()
  ) {
    return { ok: false, reason: 'IDENTITY_UNVERIFIED' };
  }
  const expectedBase = path.basename(expectedNodeExe).toLowerCase();
  if (proc.name.trim().toLowerCase() !== expectedBase) {
    return { ok: false, reason: 'EXECUTABLE_NAME_MISMATCH' };
  }
  if (normalizeWinPath(proc.executablePath) !== normalizeWinPath(expectedNodeExe)) {
    return { ok: false, reason: 'EXECUTABLE_PATH_MISMATCH' };
  }
  if (proc.ownerSid !== currentSid) return { ok: false, reason: 'SID_MISMATCH' };
  if (!commandLineMatchesScript(proc.commandLine, serverPath)) return { ok: false, reason: 'COMMANDLINE_MISMATCH' };
  if (expectedLock && expectedLock.startedAt) {
    const procMs = Date.parse(proc.creationDate);
    const lockMs = Date.parse(expectedLock.startedAt);
    if (Number.isFinite(procMs) && Number.isFinite(lockMs) && procMs > lockMs + 5000) {
      return { ok: false, reason: 'PID_REUSED' };
    }
  }
  return { ok: true };
}

async function acquireLauncherCoordLock(runtimeDir, timeoutMs = 8000) {
  fs.mkdirSync(runtimeDir, { recursive: true });
  const coordPath = path.join(runtimeDir, LAUNCHER_COORD_LOCK_FILE);
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      const fd = fs.openSync(coordPath, 'wx');
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }) + '\n', 'utf8');
      } catch {}
      fs.closeSync(fd);
      return coordPath;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      if (Date.now() >= deadline) {
        throw Object.assign(new Error('Timed out waiting for Governance Launcher single-instance coordination lock.'), {
          code: 'LAUNCHER_COORD_TIMEOUT',
        });
      }
      await sleep(50);
    }
  }
}

async function inspectExistingInstance(runtimeDir, serverPath, options) {
  const lockPath = path.join(runtimeDir, LAUNCHER_LOCK_FILE);
  if (!fs.existsSync(lockPath)) return { active: false };

  const inspectProcessFn = typeof options.inspectProcessFn === 'function'
    ? options.inspectProcessFn
    : winInspect.inspectWindowsProcess;
  const getCurrentUserSidFn = typeof options.getCurrentUserSidFn === 'function'
    ? options.getCurrentUserSidFn
    : winInspect.getCurrentUserSid;
  const checkTcpPortFn = typeof options.checkTcpPortFn === 'function'
    ? options.checkTcpPortFn
    : winInspect.checkTcpPortOpen;

  let lock;
  let rawLock;
  try {
    rawLock = fs.readFileSync(lockPath, 'utf8');
    lock = JSON.parse(rawLock);
  } catch {
    return {
      active: false,
      ambiguous: true,
      code: 'STALE_LAUNCHER_LOCK_CORRUPT',
      error: 'Existing .launcher.lock is unreadable or malformed; refusing silent deletion.',
    };
  }

  const serverPid = Number(lock && lock.serverPid);
  const serverPort = Number(lock && lock.serverPort);
  const proc = await inspectProcessFn(serverPid);
  if (proc.status === 'INSPECTION_FAILED') {
    return {
      active: false,
      ambiguous: true,
      code: 'PROCESS_INSPECTION_FAILED',
      error: 'Unable to inspect existing Owner Console process; failing closed without deleting .launcher.lock.',
    };
  }

  const currentSid = await getCurrentUserSidFn();
  const expectedNodeExe = (lock && typeof lock.serverExecutablePath === 'string' && lock.serverExecutablePath.trim())
    ? lock.serverExecutablePath.trim()
    : (options.nodeExecutable || process.execPath);
  const verified = isVerifiedServerProcess(proc, lock, serverPath, currentSid, expectedNodeExe);
  const portOpen = Number.isInteger(serverPort) && serverPort > 0
    ? await checkTcpPortFn(serverPort, '127.0.0.1', 500)
    : false;

  if (verified.ok && portOpen) {
    return { active: true, lock, proc };
  }

  if (proc.status === 'FOUND' && !verified.ok && verified.reason === 'IDENTITY_UNVERIFIED') {
    return {
      active: false,
      ambiguous: true,
      code: 'PROCESS_IDENTITY_UNVERIFIED',
      error: 'Existing process identity could not be verified; refusing silent lock removal.',
    };
  }

  if (portOpen) {
    return {
      active: false,
      ambiguous: true,
      code: 'PORT_CONFLICT',
      error: `Port ${serverPort} is occupied by a non-Governance or unverified process.`,
    };
  }

  // Positively established stale lock (NOT_FOUND or conclusively reused/different script, and port closed).
  const archiveName = `.launcher.lock.stale.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.bak`;
  fs.writeFileSync(path.join(runtimeDir, archiveName), rawLock, { encoding: 'utf8', flag: 'wx' });
  fs.unlinkSync(lockPath);
  return { active: false, recoveredStaleLock: archiveName };
}

async function shutdownLauncherOwnedResources(ownership, options = {}) {
  if (!ownership || ownership.serverOwnedByLauncher !== true) {
    return { ok: true, stoppedServer: false, reason: 'NOT_LAUNCHER_OWNED' };
  }
  const hasActiveWindowFn = typeof options.hasActiveWindowFn === 'function' ? options.hasActiveWindowFn : () => false;
  if (hasActiveWindowFn()) {
    return { ok: false, stoppedServer: false, code: 'ACTIVE_WINDOW_PRESENT' };
  }

  const inspectProcessFn = typeof options.inspectProcessFn === 'function'
    ? options.inspectProcessFn
    : winInspect.inspectWindowsProcess;
  const getCurrentUserSidFn = typeof options.getCurrentUserSidFn === 'function'
    ? options.getCurrentUserSidFn
    : winInspect.getCurrentUserSid;
  const terminatePidFn = typeof options.terminatePidFn === 'function'
    ? options.terminatePidFn
    : winInspect.terminateProcessByPid;

  const proc = await inspectProcessFn(ownership.serverPid);
  const currentSid = await getCurrentUserSidFn();
  const expectedNodeExe = ownership.nodeExecutable || process.execPath;
  const verified = isVerifiedServerProcess(
    proc,
    { serverPid: ownership.serverPid, startedAt: ownership.startedAt },
    ownership.serverPath,
    currentSid,
    expectedNodeExe
  );
  if (!verified.ok) {
    return { ok: false, stoppedServer: false, code: 'PROCESS_IDENTITY_MISMATCH', reason: verified.reason };
  }

  await terminatePidFn(ownership.serverPid);
  if (ownership.runtimeDir) {
    const lockPath = path.join(ownership.runtimeDir, LAUNCHER_LOCK_FILE);
    try {
      if (fs.existsSync(lockPath)) {
        const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        if (parsed && parsed.serverPid === ownership.serverPid) {
          fs.unlinkSync(lockPath);
        }
      }
    } catch {}
  }
  return { ok: true, stoppedServer: true };
}

function getAttemptFilePath(runtimeDir, coordPid = process.pid) {
  return path.join(runtimeDir, `.launcher.attempt.${coordPid}.json`);
}

function getCoordinatorCleanupBudgetMs(options = {}) {
  const raw = Number.isInteger(options.cancelTimeoutMs)
    ? options.cancelTimeoutMs
    : Number(process.env.GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS || DEFAULT_CANCEL_TIMEOUT_MS);
  const total = Number.isFinite(raw) ? Math.min(30000, Math.max(500, raw)) : DEFAULT_CANCEL_TIMEOUT_MS;
  return Math.max(400, Math.min(total - 1000, Math.floor(total * 0.75)));
}

async function cleanupSpawnedServerOnAbort(serverProc, runtimeDir, options = {}) {
  if (!serverProc || !serverProc.pid) {
    return { ok: true, serverPid: null, backendVerifiedGone: true };
  }
  const serverPid = serverProc.pid;
  const budgetMs = getCoordinatorCleanupBudgetMs(options);
  const deadline = Date.now() + budgetMs;
  const terminateFn = typeof options.terminatePidFn === 'function'
    ? options.terminatePidFn
    : winInspect.terminateProcessByPid;
  const inspectFn = typeof options.inspectProcessFn === 'function'
    ? options.inspectProcessFn
    : winInspect.inspectWindowsProcess;

  const termBudget = Math.max(400, Math.min(4000, Math.floor(budgetMs * 0.5)));
  if (serverProc.exitCode === null && serverProc.signalCode === null) {
    try {
      await terminateFn(serverPid, { timeoutMs: termBudget });
    } catch {
      try { serverProc.kill(); } catch {}
    }
  }

  let lastCheck = { status: 'INSPECTION_FAILED', exists: false };
  while (true) {
    const remaining = deadline - Date.now();
    try {
      lastCheck = await inspectFn(serverPid, { timeoutMs: Math.max(400, Math.min(3000, remaining > 0 ? remaining : 1000)) });
    } catch (err) {
      lastCheck = { status: 'INSPECTION_FAILED', exists: false, error: err ? err.message : 'Inspection error' };
    }
    if (lastCheck && lastCheck.status === 'NOT_FOUND') {
      if (runtimeDir) {
        try {
          const lockPath = path.join(runtimeDir, LAUNCHER_LOCK_FILE);
          if (fs.existsSync(lockPath)) {
            const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
            if (parsed && parsed.serverPid === serverPid && parsed.launcherPid === process.pid) {
              fs.unlinkSync(lockPath);
            }
          }
        } catch {}
        try {
          const attemptPath = getAttemptFilePath(runtimeDir, process.pid);
          if (fs.existsSync(attemptPath)) fs.unlinkSync(attemptPath);
        } catch {}
      }
      return { ok: true, serverPid, backendVerifiedGone: true };
    }
    if (Date.now() >= deadline) break;
    await sleep(100);
  }

  const code = lastCheck && lastCheck.status === 'INSPECTION_FAILED'
    ? 'BACKEND_INSPECTION_FAILED'
    : 'BACKEND_STILL_ALIVE';
  return {
    ok: false,
    serverPid,
    backendVerifiedGone: false,
    code,
    error: lastCheck && lastCheck.status === 'INSPECTION_FAILED'
      ? `Unable to verify termination of Owner Console PID ${serverPid}: process inspection failed.`
      : `Owner Console PID ${serverPid} remained alive after ${budgetMs} ms cancellation cleanup budget.`,
  };
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    throw Object.assign(new Error('Governance Launcher startup was cancelled.'), {
      code: 'LAUNCHER_CANCELLED',
    });
  }
}

async function launchOwnerConsole(options = {}) {
  const signal = options.signal || null;
  throwIfAborted(signal);
  const installCheck = validateInstallation(options);
  if (!installCheck.ok) {
    throw Object.assign(new Error(`${installCheck.error} ${installCheck.recovery}`), {
      code: installCheck.code,
      recovery: installCheck.recovery,
    });
  }

  const nodeCheck = checkNodeDependency(installCheck.minNodeMajor, options);
  if (!nodeCheck.ok) {
    throw Object.assign(new Error(`${nodeCheck.error} ${nodeCheck.recovery}`), {
      code: nodeCheck.code,
      recovery: nodeCheck.recovery,
    });
  }

  const edgeCheck = discoverEdgeExecutable(options);
  if (!edgeCheck.ok) {
    throw Object.assign(new Error(`${edgeCheck.error} ${edgeCheck.recovery}`), {
      code: edgeCheck.code,
      recovery: edgeCheck.recovery,
    });
  }

  const runtimeDir = path.resolve(options.runtimeDir || getDefaultRuntimeDir());
  const port = Number.isInteger(options.port) ? options.port : Number(process.env.OWNER_CONSOLE_PORT || 5762);
  const brokerPort = Number.isInteger(options.brokerPort) ? options.brokerPort : Number(process.env.BROKER_PORT || 5761);
  const startupTimeoutMs = Number.isInteger(options.startupTimeoutMs) ? options.startupTimeoutMs : 10000;
  const openBrowser = typeof options.openBrowser === 'function'
    ? options.openBrowser
    : (process.env.GOVERNANCE_TEST_INSTRUMENT_PATH
      ? async (url) => {
          fs.appendFileSync(process.env.GOVERNANCE_TEST_INSTRUMENT_PATH, JSON.stringify({ event: 'edge_launch_attempted', url }) + '\n', 'utf8');
          return { mode: 'instrumented-test-edge', pid: null, url };
        }
      : defaultOpenEdgeApp);
  const focusWindow = typeof options.focusWindow === 'function' ? options.focusWindow : defaultFocusWindow;
  const showDialog = typeof options.showDialog === 'function'
    ? options.showDialog
    : (process.env.GOVERNANCE_TEST_INSTRUMENT_PATH
      ? async (_code, url) => {
          fs.appendFileSync(process.env.GOVERNANCE_TEST_INSTRUMENT_PATH, JSON.stringify({ event: 'dialog_launched', url }) + '\n', 'utf8');
          return { pid: null, instrumented: true };
        }
      : defaultShowNativeDialog);
  const readPipeFn = typeof options.readBootstrapFromPipe === 'function' ? options.readBootstrapFromPipe : readBootstrapFromPipe;
  const armPipeFn = typeof options.armLaunchUnlockOnPipe === 'function' ? options.armLaunchUnlockOnPipe : armLaunchUnlockOnPipe;
  const manualBootstrapDialog = options.manualBootstrapDialog === true;
  const spawnFn = typeof options.spawnFn === 'function' ? options.spawnFn : spawn;

  const coordLockPath = await acquireLauncherCoordLock(runtimeDir, options.coordTimeoutMs);
  try {
    throwIfAborted(signal);
    const existing = await inspectExistingInstance(runtimeDir, installCheck.serverPath, options);
    throwIfAborted(signal);
    if (existing.ambiguous) {
      throw Object.assign(new Error(existing.error), { code: existing.code });
    }

    if (existing.active) {
      const focused = await focusWindow(existing.lock.browserPid);
      let browserLaunch = null;
      let fallbackUsed = false;
      if (!focused) {
        if (!existing.lock.pipePath) {
          throw new Error('Existing Owner Console lock is missing Named Pipe path.');
        }
        let armed = false;
        if (!manualBootstrapDialog) {
          try {
            await armPipeFn(existing.lock.pipePath);
            armed = true;
          } catch {}
        }
        if (armed) {
          browserLaunch = await openBrowser(existing.lock.url, edgeCheck.edgeExecutable);
        } else {
          const boot = await readPipeFn(existing.lock.pipePath);
          fallbackUsed = true;
          browserLaunch = await openBrowser(existing.lock.url, edgeCheck.edgeExecutable);
          await showDialog(boot.code, existing.lock.url);
        }
        try {
          const updated = { ...existing.lock, browserPid: browserLaunch?.pid || existing.lock.browserPid };
          fs.writeFileSync(path.join(runtimeDir, LAUNCHER_LOCK_FILE), JSON.stringify(updated, null, 2) + '\n', 'utf8');
        } catch {}
      }
      return {
        ok: true,
        mode: 'focused_existing',
        authMode: fallbackUsed ? 'manual_bootstrap_fallback' : (focused ? 'existing_window' : 'launcher_armed'),
        focusedWindow: focused,
        url: existing.lock.url,
        pipePath: existing.lock.pipePath,
        browserLaunch,
        ownership: {
          serverOwnedByLauncher: false,
          serverPid: existing.lock.serverPid,
          browserOwnedByLauncher: Boolean(browserLaunch),
          browserPid: browserLaunch ? browserLaunch.pid : existing.lock.browserPid,
          brokerManagedBySupervisor: true,
          runtimeDir,
          serverPath: installCheck.serverPath,
        },
      };
    }

    // Spawn new Owner Console BFF with hidden window and zero credentials in CLI args/env.
    const env = {
      ...process.env,
      OWNER_CONSOLE_PORT: String(port),
      BROKER_PORT: String(brokerPort),
    };
    if (options.stateDir) env.BROKER_STATE_DIR = options.stateDir;
    if (options.autoStart === false) env.GOVERNANCE_AUTOSTART = '0';
    delete env.BROKER_OWNER_TOKEN;
    delete env.BROKER_API_TOKEN;
    delete env.BROKER_PET_TOKEN;

    const serverProc = spawnFn(nodeCheck.nodeExecutable, [installCheck.serverPath], {
      cwd: path.dirname(installCheck.serverPath),
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    if (serverProc && serverProc.pid) {
      const attemptMeta = {
        pid: process.pid,
        serverPid: serverProc.pid,
        nodeExecutable: nodeCheck.nodeExecutable,
        serverPath: installCheck.serverPath,
        runtimeDir,
        startedAt: new Date().toISOString(),
      };
      try {
        fs.writeFileSync(getAttemptFilePath(runtimeDir, process.pid), JSON.stringify(attemptMeta, null, 2) + '\n', 'utf8');
      } catch {}
      if (typeof options.onServerSpawned === 'function') {
        options.onServerSpawned(attemptMeta);
      } else if (require.main === module) {
        process.stdout.write(`${SPAWNED_SIGNAL_PREFIX}${JSON.stringify(attemptMeta)}\n`);
      }
    }

    let info;
    try {
      info = await new Promise((resolve, reject) => {
        let outBuf = '';
        let errBuf = '';
        let settled = false;
        const finish = (err, val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (signal && onAbort) signal.removeEventListener('abort', onAbort);
          if (err) reject(err);
          else resolve(val);
        };
        const timer = setTimeout(() => {
          finish(Object.assign(new Error(`Owner Console startup timeout after ${startupTimeoutMs} ms: ${redactString(errBuf || outBuf)}`), {
            code: 'BACKEND_START_TIMEOUT',
          }));
        }, startupTimeoutMs);

        const onAbort = () => {
          finish(Object.assign(new Error('Governance Launcher startup was cancelled while waiting for backend readiness.'), {
            code: 'LAUNCHER_CANCELLED',
          }));
        };
        if (signal) {
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener('abort', onAbort, { once: true });
        }

        serverProc.stdout.on('data', (chunk) => {
          outBuf += chunk.toString('utf8');
          const m = /Owner Console listening on (http:\/\/127\.0\.0\.1:(\d+)) \(Broker target: [^;]+; pipe: ([^)]+)\)/.exec(outBuf);
          if (m) {
            finish(null, { url: m[1], actualPort: Number(m[2]), pipePath: m[3].trim() });
          }
        });
        serverProc.stderr.on('data', (d) => { errBuf += d.toString('utf8'); });
        serverProc.on('error', (err) => finish(err));
        serverProc.on('exit', (code) => {
          finish(Object.assign(new Error(`Owner Console exited early (${code}): ${redactString(errBuf)}`), {
            code: 'BACKEND_EARLY_EXIT',
          }));
        });
      });
    } catch (waitErr) {
      const cleanupRes = await cleanupSpawnedServerOnAbort(serverProc, runtimeDir, options);
      waitErr.cleanupResult = cleanupRes;
      throw waitErr;
    }

    let postLaunchOutBuf = '';
    let dialogRequestInFlight = false;
    if (serverProc && serverProc.stdout && typeof serverProc.stdout.on === 'function') {
      serverProc.stdout.on('data', (chunk) => {
        postLaunchOutBuf += chunk.toString('utf8');
        const lines = postLaunchOutBuf.split(/\r?\n/);
        postLaunchOutBuf = lines.pop() || '';
        for (const line of lines) {
          if (line.trim() === 'GOVERNANCE_REQUEST_BOOTSTRAP_DIALOG' && !dialogRequestInFlight) {
            dialogRequestInFlight = true;
            Promise.resolve()
              .then(() => readPipeFn(info.pipePath))
              .then((boot) => showDialog(boot.code, info.url))
              .catch(() => {})
              .finally(() => { dialogRequestInFlight = false; });
          }
        }
      });
    }

    try {
      throwIfAborted(signal);
      let expiresAt = null;
      let browserLaunch = null;
      let dialogProc = null;
      let fallbackUsed = false;

      const useManualFallback = async () => {
        const boot = await readPipeFn(info.pipePath);
        expiresAt = boot.expiresAt;
        fallbackUsed = true;
        throwIfAborted(signal);
        browserLaunch = await openBrowser(info.url, edgeCheck.edgeExecutable);
        throwIfAborted(signal);
        dialogProc = await showDialog(boot.code, info.url);
      };

      if (manualBootstrapDialog) {
        await useManualFallback();
      } else {
        let armed = null;
        try {
          armed = await armPipeFn(info.pipePath);
        } catch {
          armed = null;
        }
        if (armed && armed.ok === true && armed.armed === true) {
          expiresAt = armed.expiresAt;
          throwIfAborted(signal);
          browserLaunch = await openBrowser(info.url, edgeCheck.edgeExecutable);
        } else {
          await useManualFallback();
        }
      }
      throwIfAborted(signal);

      const lockMeta = {
        lockVersion: 1,
        launcherPid: process.pid,
        serverPid: serverProc.pid,
        serverExecutablePath: nodeCheck.nodeExecutable,
        serverPort: info.actualPort,
        url: info.url,
        pipePath: info.pipePath,
        browserPid: browserLaunch?.pid || null,
        installRoot: installCheck.installRoot,
        version: installCheck.version,
        startedAt: new Date().toISOString(),
      };
      fs.writeFileSync(path.join(runtimeDir, LAUNCHER_LOCK_FILE), JSON.stringify(lockMeta, null, 2) + '\n', 'utf8');
      try {
        const attemptPath = getAttemptFilePath(runtimeDir, process.pid);
        if (fs.existsSync(attemptPath)) fs.unlinkSync(attemptPath);
      } catch {}

      return {
        ok: true,
        mode: 'launched_new',
        authMode: fallbackUsed ? 'manual_bootstrap_fallback' : 'launcher_armed',
        url: info.url,
        pipePath: info.pipePath,
        expiresAt,
        serverProc,
        browserLaunch,
        dialogProc,
        ownership: {
          serverOwnedByLauncher: true,
          serverPid: serverProc.pid,
          nodeExecutable: nodeCheck.nodeExecutable,
          browserOwnedByLauncher: true,
          browserPid: browserLaunch?.pid || null,
          brokerManagedBySupervisor: true,
          startedAt: lockMeta.startedAt,
          runtimeDir,
          serverPath: installCheck.serverPath,
        },
      };
    } catch (err) {
      // Clean up only the serverProc just spawned by this failed/cancelled startup attempt.
      const cleanupRes = await cleanupSpawnedServerOnAbort(serverProc, runtimeDir, options);
      err.cleanupResult = cleanupRes;
      throw err;
    }
  } finally {
    try { fs.unlinkSync(coordLockPath); } catch {}
  }
}

if (require.main === module) {
  const startupAbort = new AbortController();
  let stdinBuf = '';
  const onStdinData = (chunk) => {
    stdinBuf += chunk.toString('utf8');
    const lines = stdinBuf.split(/\r?\n/);
    stdinBuf = lines.pop() || '';
    for (const line of lines) {
      if (line.trim() === CANCEL_SIGNAL_LINE) {
        startupAbort.abort();
      }
    }
  };
  if (process.stdin && typeof process.stdin.on === 'function') {
    process.stdin.on('data', onStdinData);
    process.stdin.resume();
  }

  launchOwnerConsole({ signal: startupAbort.signal })
    .then((res) => {
      if (process.stdin && typeof process.stdin.off === 'function') {
        process.stdin.off('data', onStdinData);
        process.stdin.pause();
      }
      if (startupAbort.signal.aborted) {
        process.exit(1);
        return;
      }
      const payload = {
        ok: true,
        pid: process.pid,
        mode: res.mode,
        url: res.url,
        browserMode: res.browserLaunch?.mode || 'focused',
        serverPid: res.ownership?.serverPid || null,
      };
      // Emit explicit startup-success signal exactly once after all startup steps succeed.
      process.stdout.write(`${READY_SIGNAL_PREFIX}${JSON.stringify(payload)}\n`);

      // Keep coordinator alive while it owns the newly spawned Owner Console backend.
      if (res.mode === 'launched_new' && res.serverProc) {
        const cleanupLockIfOwned = () => {
          try {
            const lockPath = path.join(res.ownership.runtimeDir, LAUNCHER_LOCK_FILE);
            if (fs.existsSync(lockPath)) {
              const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
              if (parsed && parsed.serverPid === res.ownership.serverPid && parsed.launcherPid === process.pid) {
                fs.unlinkSync(lockPath);
              }
            }
          } catch {}
        };
        if (res.serverProc.exitCode !== null || res.serverProc.signalCode !== null) {
          cleanupLockIfOwned();
          process.exit(0);
          return;
        }
        res.serverProc.once('exit', () => {
          cleanupLockIfOwned();
          process.exit(0);
        });
        const gracefulCoordinatorExit = () => {
          // Do not blindly kill backend or Broker on coordinator signal; exit cleanly.
          process.exit(0);
        };
        process.once('SIGINT', gracefulCoordinatorExit);
        process.once('SIGTERM', gracefulCoordinatorExit);
      }
    })
    .catch((err) => {
      if (err && err.code === 'LAUNCHER_CANCELLED') {
        const cr = err.cleanupResult || { ok: true, serverPid: null, backendVerifiedGone: true };
        const ack = {
          ok: Boolean(cr.ok),
          pid: process.pid,
          serverPid: cr.serverPid ?? null,
          backendVerifiedGone: Boolean(cr.backendVerifiedGone),
          code: cr.code || 'CANCELLED',
          error: cr.error || null,
        };
        process.stdout.write(`${CANCEL_ACK_PREFIX}${JSON.stringify(ack)}\n`);
        process.exit(cr.ok ? 124 : 125);
        return;
      }
      const msg = redactString(err && err.message ? err.message : 'Launcher failed.');
      process.stderr.write(`Launcher failed: ${msg}\n`);
      if (process.env.GOVERNANCE_NO_ERROR_DIALOG !== '1') {
        showNativeErrorDialog('Governance Launcher Error', msg);
      }
      process.exit(1);
    });
}

module.exports = {
  LAUNCHER_LOCK_FILE,
  LAUNCHER_COORD_LOCK_FILE,
  READY_SIGNAL_PREFIX,
  SPAWNED_SIGNAL_PREFIX,
  CANCEL_ACK_PREFIX,
  CANCEL_SIGNAL_LINE,
  getCoordinatorCleanupBudgetMs,
  cleanupSpawnedServerOnAbort,
  validateInstallation,
  checkNodeDependency,
  discoverEdgeExecutable,
  readBootstrapFromPipe,
  armLaunchUnlockOnPipe,
  defaultOpenEdgeApp,
  defaultFocusWindow,
  defaultShowNativeDialog,
  showNativeErrorDialog,
  commandLineMatchesScript,
  isVerifiedServerProcess,
  shutdownLauncherOwnedResources,
  launchOwnerConsole,
};
