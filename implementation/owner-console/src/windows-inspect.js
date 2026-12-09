// Windows-specific process identity, TCP port listener, process termination,
// and read-only Edge Native Messaging inspection utilities.
// Never modifies Registry, Edge profile, or manifest files.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const DEFAULT_EDGE_NM_REG_KEY = 'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.governance.broker_bridge';
const DEFAULT_HOST_NAME = 'com.governance.broker_bridge';
const DEFAULT_EXPECTED_EXTENSION_ID = 'oedbgdahjdbpahemcfnmjcleccdhlgpi';
const EDGE_NM_VALID_STATUS = 'VERIFIED_OK';

let cachedCurrentUserSid = null;

function runPowershellJson(script, timeoutMs = 8000) {
  return execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', windowsHide: true, timeout: timeoutMs }
  ).then(({ stdout }) => {
    const trimmed = String(stdout || '').trim();
    return trimmed ? JSON.parse(trimmed) : null;
  });
}

async function getCurrentUserSid() {
  if (cachedCurrentUserSid) return cachedCurrentUserSid;
  if (process.platform !== 'win32') {
    return `${process.getuid ? process.getuid() : 'non-win32'}`;
  }
  const res = await runPowershellJson(
    '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value | ConvertTo-Json -Compress'
  );
  cachedCurrentUserSid = typeof res === 'string' ? res : String(res || '');
  return cachedCurrentUserSid;
}

function parseWmiDate(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  // WMI DMTF datetime: yyyyMMddHHmmss.ffffff+UUU or ISO string from CIM
  const isoMs = Date.parse(raw);
  if (Number.isFinite(isoMs)) return new Date(isoMs).toISOString();
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(raw);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

async function inspectWindowsProcess(pid, options = {}) {
  const numericPid = Number(pid);
  if (!Number.isInteger(numericPid) || numericPid <= 0) {
    return { status: 'INSPECTION_FAILED', exists: false, pid: numericPid, error: 'Invalid PID for process inspection.' };
  }
  if (process.platform !== 'win32') {
    try {
      process.kill(numericPid, 0);
      return {
        status: 'FOUND',
        exists: true,
        pid: numericPid,
        name: null,
        executablePath: null,
        commandLine: null,
        ownerSid: null,
        creationDate: null,
      };
    } catch (err) {
      if (err && err.code === 'ESRCH') {
        return { status: 'NOT_FOUND', exists: false, pid: numericPid };
      }
      return {
        status: 'INSPECTION_FAILED',
        exists: false,
        pid: numericPid,
        error: err ? String(err.message || err.code || 'Process inspection failed.') : 'Process inspection failed.',
      };
    }
  }

  const ps = [
    '$ErrorActionPreference = "Stop"',
    `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${numericPid}"`,
    'if (-not $p) { @{ exists = $false } | ConvertTo-Json -Compress; exit 0 }',
    '$sid = $null',
    'try { $owner = Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid; if ($owner -and $owner.Sid) { $sid = [string]$owner.Sid } } catch {}',
    '$created = if ($p.CreationDate) { $p.CreationDate.ToUniversalTime().ToString("o") } else { $null }',
    '@{ exists = $true; pid = [int]$p.ProcessId; name = $p.Name; executablePath = $p.ExecutablePath; commandLine = $p.CommandLine; ownerSid = $sid; creationDate = $created } | ConvertTo-Json -Compress',
  ].join('\n');

  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 8000;
  const queryFn = typeof options.runPowershellFn === 'function'
    ? options.runPowershellFn
    : (script) => runPowershellJson(script, timeoutMs);
  try {
    const info = await queryFn(ps);
    if (!info || typeof info.exists !== 'boolean') {
      return {
        status: 'INSPECTION_FAILED',
        exists: false,
        pid: numericPid,
        error: 'Unexpected empty or malformed Win32_Process inspection response.',
      };
    }
    if (info.exists === false) {
      return { status: 'NOT_FOUND', exists: false, pid: numericPid };
    }
    return {
      status: 'FOUND',
      exists: true,
      pid: Number(info.pid),
      name: info.name || null,
      executablePath: info.executablePath || null,
      commandLine: info.commandLine || null,
      ownerSid: info.ownerSid || null,
      creationDate: parseWmiDate(info.creationDate),
    };
  } catch (err) {
    return {
      status: 'INSPECTION_FAILED',
      exists: false,
      pid: numericPid,
      error: err ? String(err.message || 'Win32_Process CIM query failed.') : 'Win32_Process CIM query failed.',
    };
  }
}

async function listWindowsNodeProcesses() {
  if (process.platform !== 'win32') return [];
  const ps = [
    '$ErrorActionPreference = "Stop"',
    '$procs = @(Get-CimInstance Win32_Process -Filter "Name = \'node.exe\'")',
    '$out = foreach ($p in $procs) {',
    '  $sid = $null',
    '  try { $owner = Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid; if ($owner -and $owner.Sid) { $sid = [string]$owner.Sid } } catch {}',
    '  $created = if ($p.CreationDate) { $p.CreationDate.ToUniversalTime().ToString("o") } else { $null }',
    '  [PSCustomObject]@{ pid = [int]$p.ProcessId; name = $p.Name; executablePath = $p.ExecutablePath; commandLine = $p.CommandLine; ownerSid = $sid; creationDate = $created }',
    '}',
    '@($out) | ConvertTo-Json -Compress',
  ].join('\n');

  try {
    const parsed = await runPowershellJson(ps);
    const arr = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
    return arr.map((p) => ({
      exists: true,
      pid: Number(p.pid),
      name: p.name || null,
      executablePath: p.executablePath || null,
      commandLine: p.commandLine || null,
      ownerSid: p.ownerSid || null,
      creationDate: parseWmiDate(p.creationDate),
    }));
  } catch {
    return [];
  }
}

function checkTcpPortOpen(port, host = '127.0.0.1', timeoutMs = 800) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    let settled = false;
    const finish = (open) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(open);
    };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}

async function inspectTcpListenerPid(port, host = '127.0.0.1') {
  if (process.platform !== 'win32') return null;
  const numericPort = Number(port);
  if (!Number.isInteger(numericPort) || numericPort <= 0) return null;
  const safeHost = host === 'localhost' ? '127.0.0.1' : host;
  const ps = [
    '$ErrorActionPreference = "SilentlyContinue"',
    `$c = Get-NetTCPConnection -LocalAddress '${safeHost.replace(/'/g, "''")}' -LocalPort ${numericPort} -State Listen | Select-Object -First 1`,
    'if ($c) { [int]$c.OwningProcess | ConvertTo-Json -Compress } else { "null" }',
  ].join('\n');
  try {
    const res = await runPowershellJson(ps, 4000);
    return Number.isInteger(res) && res > 0 ? res : null;
  } catch {
    return null;
  }
}

async function terminateProcessByPid(pid, options = {}) {
  const numericPid = Number(pid);
  if (!Number.isInteger(numericPid) || numericPid <= 0) {
    throw new Error('Invalid PID for termination.');
  }
  if (process.platform !== 'win32') {
    process.kill(numericPid, 'SIGKILL');
    return true;
  }
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
    ? Math.min(8000, Math.max(500, options.timeoutMs))
    : 4000;
  try {
    await execFileAsync('taskkill.exe', ['/PID', String(numericPid), '/T', '/F'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: timeoutMs,
    });
  } catch (err) {
    // taskkill /T /F can exit 128 if a transient grandchild exited mid-walk after terminating numericPid.
    const postCheck = await inspectWindowsProcess(numericPid);
    if (postCheck.status !== 'NOT_FOUND') {
      throw err;
    }
  }
  return true;
}

async function readRegistryDefaultValue(regKeyPath) {
  if (process.platform !== 'win32') {
    return { status: 'UNKNOWN', value: null, error: 'Non-Windows host' };
  }
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', regKeyPath, '/ve'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    const lines = String(stdout || '').split(/\r?\n/);
    for (const line of lines) {
      const m = /\(Default\)\s+REG_\w+\s+(.+)$/i.exec(line.trim());
      if (m) {
        return { status: 'FOUND', value: m[1].trim(), error: null };
      }
    }
    return { status: 'UNKNOWN', value: null, error: 'Default registry value not found.' };
  } catch (err) {
    const msg = String(err && (err.stderr || err.message) || '');
    if (/unable to find/i.test(msg)) {
      return { status: 'NOT_REGISTERED', value: null, error: 'Registry key not found.' };
    }
    return { status: 'UNKNOWN', value: null, error: 'Unable to inspect Edge Native Messaging registry key.' };
  }
}

async function inspectEdgeNativeMessaging(options = {}) {
  const regKey = options.regKey || DEFAULT_EDGE_NM_REG_KEY;
  const expectedHostName = options.expectedHostName || DEFAULT_HOST_NAME;
  const expectedExtensionId = options.expectedExtensionId || DEFAULT_EXPECTED_EXTENSION_ID;
  const readRegFn = typeof options.readRegistryFn === 'function'
    ? options.readRegistryFn
    : readRegistryDefaultValue;

  const reg = await readRegFn(regKey);
  if (reg.status === 'UNKNOWN') {
    return {
      status: 'UNKNOWN',
      registryKey: regKey,
      registryStatus: 'UNKNOWN',
      manifestPath: null,
      manifestExists: false,
      manifestHostName: null,
      allowedExtensionIds: [],
      expectedExtensionId,
      extensionIdConsistent: null,
      launcherPath: null,
      launcherExists: false,
      detail: reg.error || 'Registry inspection unavailable.',
    };
  }
  if (reg.status === 'NOT_REGISTERED' || !reg.value) {
    return {
      status: 'NOT_REGISTERED',
      registryKey: regKey,
      registryStatus: 'NOT_REGISTERED',
      manifestPath: null,
      manifestExists: false,
      manifestHostName: null,
      allowedExtensionIds: [],
      expectedExtensionId,
      extensionIdConsistent: false,
      launcherPath: null,
      launcherExists: false,
      detail: 'Edge Native Messaging host is not registered in HKCU.',
    };
  }

  const manifestPath = reg.value;
  const manifestExists = fs.existsSync(manifestPath);
  if (!manifestExists) {
    return {
      status: 'MANIFEST_MISSING',
      registryKey: regKey,
      registryStatus: 'REGISTERED',
      manifestPath,
      manifestExists: false,
      manifestHostName: null,
      allowedExtensionIds: [],
      expectedExtensionId,
      extensionIdConsistent: false,
      launcherPath: null,
      launcherExists: false,
      detail: 'Registered manifest file does not exist on disk.',
    };
  }

  let parsed = null;
  try {
    const rawManifest = fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '');
    parsed = JSON.parse(rawManifest);
  } catch {
    return {
      status: 'MANIFEST_INVALID',
      registryKey: regKey,
      registryStatus: 'REGISTERED',
      manifestPath,
      manifestExists: true,
      manifestHostName: null,
      allowedExtensionIds: [],
      expectedExtensionId,
      extensionIdConsistent: false,
      launcherPath: null,
      launcherExists: false,
      detail: 'Native Messaging manifest JSON is invalid.',
    };
  }

  const manifestHostName = typeof parsed.name === 'string' ? parsed.name : null;
  const rawLauncher = typeof parsed.path === 'string' ? parsed.path : null;
  const launcherPath = rawLauncher
    ? (path.isAbsolute(rawLauncher) ? rawLauncher : path.resolve(path.dirname(manifestPath), rawLauncher))
    : null;
  const launcherExists = Boolean(launcherPath && fs.existsSync(launcherPath));
  const allowedOrigins = Array.isArray(parsed.allowed_origins) ? parsed.allowed_origins : [];
  const allowedExtensionIds = allowedOrigins
    .map((origin) => {
      const m = /^chrome-extension:\/\/([a-p]{32})\/?$/i.exec(String(origin || '').trim());
      return m ? m[1].toLowerCase() : null;
    })
    .filter(Boolean);

  const hostOk = manifestHostName === expectedHostName;
  const extensionIdConsistent = expectedExtensionId
    ? allowedExtensionIds.includes(expectedExtensionId.toLowerCase())
    : allowedExtensionIds.length > 0;

  let status = EDGE_NM_VALID_STATUS;
  let detail = 'Edge Native Messaging registration, manifest, launcher, and Extension ID are consistent.';
  if (!hostOk) {
    status = 'HOST_NAME_MISMATCH';
    detail = `Manifest host name '${manifestHostName || ''}' does not match '${expectedHostName}'.`;
  } else if (!launcherExists) {
    status = 'LAUNCHER_MISSING';
    detail = 'Manifest launcher path does not exist on disk.';
  } else if (!extensionIdConsistent) {
    status = 'EXTENSION_ID_MISMATCH';
    detail = 'Manifest allowed_origins does not contain the expected Extension ID.';
  }

  return {
    status,
    registryKey: regKey,
    registryStatus: 'REGISTERED',
    manifestPath,
    manifestExists: true,
    manifestHostName,
    allowedExtensionIds,
    expectedExtensionId,
    extensionIdConsistent,
    launcherPath,
    launcherExists,
    detail,
  };
}

module.exports = {
  DEFAULT_EDGE_NM_REG_KEY,
  DEFAULT_HOST_NAME,
  DEFAULT_EXPECTED_EXTENSION_ID,
  EDGE_NM_VALID_STATUS,
  getCurrentUserSid,
  inspectWindowsProcess,
  listWindowsNodeProcesses,
  checkTcpPortOpen,
  inspectTcpListenerPid,
  terminateProcessByPid,
  readRegistryDefaultValue,
  inspectEdgeNativeMessaging,
};
