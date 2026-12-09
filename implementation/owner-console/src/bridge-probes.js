// Bounded, short-lived, read-only stdio readiness probes for Broker MCP Server (worker DPAPI)
// and Extension Native Messaging Host (pet DPAPI) — GOV-P2-4.3 & GOV-P2-4.3-C1.
// Never persists processes, never exposes secrets, never terminates unverified/mismatched PIDs,
// and never claims external Antigravity/Edge attachment.

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const {
  getDefaultCredentialDir,
  getRoleCredentialPath,
  dpapiUnprotect,
  readAndDecryptRoleFile,
  inspectRoleCredential,
} = require('../../extension-host/src/dpapi');
const { encodeMessage, createFrameDecoder } = require('../../extension-host/src/framing');
const { redactString } = require('./sanitize');
const winInspect = require('./windows-inspect');

const DEFAULT_PROBE_TIMEOUT_MS = 5000;
const DEFAULT_CLEANUP_TIMEOUT_MS = 2500;
const DEFAULT_MAX_CAPTURE_BYTES = 64 * 1024;
const DEFAULT_CREATION_TOLERANCE_MS = 10000;
const INITIAL_CREATION_ROUNDING_TOLERANCE_MS = 5;
const ALLOWED_CHILD_ENV_KEYS = ['SystemRoot', 'ComSpec', 'PATH', 'Path'];

function buildBaseChildEnv(brokerPort) {
  const env = {};
  for (const key of ALLOWED_CHILD_ENV_KEYS) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }
  env.BROKER_PORT = String(brokerPort);
  return env;
}

function resolveHostLocalAppData(credentialDir) {
  if (typeof credentialDir !== 'string' || !credentialDir.trim()) {
    return process.env.LOCALAPPDATA || '';
  }
  const resolved = path.resolve(credentialDir);
  const parent = path.dirname(resolved);
  if (path.basename(resolved).toLowerCase() === 'credentials' && path.basename(parent).toLowerCase() === 'governance') {
    return path.dirname(parent);
  }
  return process.env.LOCALAPPDATA || '';
}

function isBrokerHealthy(brokerStatus) {
  return Boolean(
    brokerStatus &&
    (brokerStatus.state === 'RUNNING_SUPERVISED' || brokerStatus.state === 'ATTACHED_EXTERNAL') &&
    brokerStatus.health &&
    brokerStatus.health.ok === true
  );
}

function canonicalizePath(targetPath) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return '';
  let resolved = path.resolve(targetPath.trim());
  try {
    resolved = fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved);
  } catch {}
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function commandLineMatchesScript(commandLine, expectedScriptPath) {
  if (typeof commandLine !== 'string' || !commandLine.trim()) return false;
  if (typeof expectedScriptPath !== 'string' || !expectedScriptPath.trim()) return false;
  const cmdNorm = process.platform === 'win32' ? commandLine.toLowerCase() : commandLine;
  const scriptNorm = canonicalizePath(expectedScriptPath);
  const resolvedNorm = process.platform === 'win32'
    ? path.resolve(expectedScriptPath).toLowerCase()
    : path.resolve(expectedScriptPath);
  return cmdNorm.includes(scriptNorm) || cmdNorm.includes(resolvedNorm);
}

function verifyProbeProcessIdentity(proc, identityRecord) {
  if (!proc || proc.status !== 'FOUND' || proc.exists !== true) {
    return {
      ok: false,
      code: 'PROCESS_INSPECTION_FAILED',
      reason: 'Process existence could not be confirmed for probe cleanup.',
    };
  }
  if (!Number.isInteger(proc.pid) || proc.pid !== identityRecord.pid) {
    return {
      ok: false,
      code: 'PROCESS_IDENTITY_MISMATCH',
      reason: `Inspected PID (${proc.pid}) did not match expected probe PID (${identityRecord.pid}).`,
    };
  }

  const actualExe = canonicalizePath(proc.executablePath);
  const expectedExe = canonicalizePath(identityRecord.expectedExecutablePath);
  if (!actualExe || !expectedExe || actualExe !== expectedExe) {
    return {
      ok: false,
      code: 'PROCESS_IDENTITY_MISMATCH',
      reason: 'Probe executablePath is missing or does not match expected Node binary.',
    };
  }

  if (!commandLineMatchesScript(proc.commandLine, identityRecord.expectedScriptPath)) {
    return {
      ok: false,
      code: 'PROCESS_IDENTITY_MISMATCH',
      reason: 'Probe commandLine is missing or does not match expected probe script.',
    };
  }

  if (identityRecord.expectedOwnerSid) {
    if (!proc.ownerSid || proc.ownerSid !== identityRecord.expectedOwnerSid) {
      return {
        ok: false,
        code: 'PROCESS_IDENTITY_MISMATCH',
        reason: 'Probe ownerSid is missing or does not match current user SID.',
      };
    }
  }

  const initMs = typeof identityRecord.initialCreationDate === 'string' && identityRecord.initialCreationDate.trim()
    ? Date.parse(identityRecord.initialCreationDate)
    : NaN;
  if (!Number.isFinite(initMs)) {
    return {
      ok: false,
      code: 'PROCESS_IDENTITY_UNVERIFIED',
      reason: 'Original process creation timestamp anchor is missing or invalid; refusing termination.',
    };
  }

  const creationMs = typeof proc.creationDate === 'string' ? Date.parse(proc.creationDate) : NaN;
  if (!Number.isFinite(creationMs)) {
    return {
      ok: false,
      code: 'PROCESS_IDENTITY_UNVERIFIED',
      reason: 'Probe process creationDate is missing or invalid.',
    };
  }

  if (Math.abs(creationMs - initMs) > INITIAL_CREATION_ROUNDING_TOLERANCE_MS) {
    return {
      ok: false,
      code: 'PROCESS_IDENTITY_MISMATCH',
      reason: 'Probe creationDate does not match original process instance anchor (possible PID reuse).',
    };
  }

  const toleranceMs = Number.isInteger(identityRecord.creationToleranceMs)
    ? identityRecord.creationToleranceMs
    : DEFAULT_CREATION_TOLERANCE_MS;
  if (Math.abs(creationMs - identityRecord.spawnedAtMs) > toleranceMs) {
    return {
      ok: false,
      code: 'PROCESS_IDENTITY_MISMATCH',
      reason: 'Probe creationDate falls outside expected spawn window (possible PID reuse).',
    };
  }

  return { ok: true };
}

// Handle-bound Windows verification + termination + wait:
// Opens ONE OS process handle (OpenProcess), queries PID/exe/cmd/SID/CreationTime THROUGH that handle,
// verifies identity, calls TerminateProcess(hProc, 1), waits via WaitForSingleObject(hProc, timeoutMs),
// and closes hProc in finally — zero PID lookup between verification and termination.
async function defaultHandleVerifyAndTerminateWindows(identityRecord, cleanupTimeoutMs = DEFAULT_CLEANUP_TIMEOUT_MS) {
  const numericPid = Number(identityRecord && identityRecord.pid);
  if (!Number.isInteger(numericPid) || numericPid <= 0) {
    return { ok: false, status: 'HANDLE_OPEN_FAILED', code: 'PROCESS_HANDLE_OPEN_FAILED', error: 'Invalid PID.' };
  }
  const initAnchorMs = typeof (identityRecord && identityRecord.initialCreationDate) === 'string' && identityRecord.initialCreationDate.trim()
    ? Date.parse(identityRecord.initialCreationDate)
    : NaN;
  if (!Number.isFinite(initAnchorMs)) {
    return {
      ok: false,
      status: 'IDENTITY_UNVERIFIED',
      code: 'PROCESS_IDENTITY_UNVERIFIED',
      error: 'Original process creation timestamp anchor is missing or invalid; refusing termination.',
    };
  }
  if (process.platform !== 'win32') {
    return { ok: false, status: 'HANDLE_OPEN_FAILED', code: 'PROCESS_HANDLE_OPEN_FAILED', error: 'Non-Windows host.' };
  }

  const boundedTimeout = Math.min(8000, Math.max(200, cleanupTimeoutMs));
  const payload = {
    pid: numericPid,
    expectedExe: canonicalizePath(identityRecord.expectedExecutablePath),
    expectedScript: canonicalizePath(identityRecord.expectedScriptPath),
    expectedScriptResolved: path.resolve(identityRecord.expectedScriptPath || '').toLowerCase(),
    expectedSid: identityRecord.expectedOwnerSid || '',
    spawnedAtMs: Number(identityRecord.spawnedAtMs) || 0,
    initialCreationDate: identityRecord.initialCreationDate || '',
    creationToleranceMs: Number.isInteger(identityRecord.creationToleranceMs)
      ? identityRecord.creationToleranceMs
      : DEFAULT_CREATION_TOLERANCE_MS,
    cleanupTimeoutMs: boundedTimeout,
  };

  const psScript = [
    '$ErrorActionPreference = "Stop"',
    '$cfg = [Console]::In.ReadLine() | ConvertFrom-Json',
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'using System.Security.Principal;',
    'using System.Text;',
    'public class GovHandleTerminator {',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool CloseHandle(IntPtr h);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern int GetProcessId(IntPtr h);',
    '  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern bool QueryFullProcessImageNameW(IntPtr h, int flags, StringBuilder exe, ref int size);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetProcessTimes(IntPtr h, out long ct, out long et, out long kt, out long ut);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool TerminateProcess(IntPtr h, uint exitCode);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern uint WaitForSingleObject(IntPtr h, uint ms);',
    '  [DllImport("advapi32.dll", SetLastError=true)] public static extern bool OpenProcessToken(IntPtr h, uint access, out IntPtr tok);',
    '  [DllImport("advapi32.dll", SetLastError=true)] public static extern bool GetTokenInformation(IntPtr tok, int cls, IntPtr buf, int len, out int ret);',
    '  [DllImport("ntdll.dll")] public static extern int NtQueryInformationProcess(IntPtr h, int cls, IntPtr buf, int len, out int ret);',
    '  public static string Run(int pid, string expExe, string expScript, string expScriptRes, string expSid, long spawnedAtMs, string initCtIso, int tolMs, int timeoutMs) {',
    '    IntPtr h = OpenProcess(0x00101001, false, pid);',
    '    if (h == IntPtr.Zero) {',
    '      int err = Marshal.GetLastWin32Error();',
    '      if (err == 87) return "NOT_FOUND|";',
    '      return "HANDLE_OPEN_FAILED|" + err;',
    '    }',
    '    try {',
    '      int actualPid = GetProcessId(h);',
    '      if (actualPid != pid) return "IDENTITY_MISMATCH|PID mismatch";',
    '      var sb = new StringBuilder(2048); int sz = sb.Capacity;',
    '      if (!QueryFullProcessImageNameW(h, 0, sb, ref sz)) return "INSPECTION_FAILED|QueryFullProcessImageNameW failed";',
    '      string actualExe = sb.ToString().ToLowerInvariant();',
    '      if (string.IsNullOrEmpty(actualExe) || actualExe != expExe) return "IDENTITY_MISMATCH|Executable mismatch";',
    '      long ct, et, kt, ut;',
    '      if (!GetProcessTimes(h, out ct, out et, out kt, out ut)) return "INSPECTION_FAILED|GetProcessTimes failed";',
    '      DateTime ctUtc = DateTime.FromFileTimeUtc(ct);',
    '      long ctMs = new DateTimeOffset(ctUtc).ToUnixTimeMilliseconds();',
    '      if (Math.Abs(ctMs - spawnedAtMs) > tolMs) return "IDENTITY_MISMATCH|Creation time outside spawn window";',
    '      DateTimeOffset initDto;',
    '      if (string.IsNullOrEmpty(initCtIso) || !DateTimeOffset.TryParse(initCtIso, out initDto)) return "IDENTITY_UNVERIFIED|Original process creation timestamp anchor is missing or invalid";',
    '      if (Math.Abs(ctMs - initDto.ToUnixTimeMilliseconds()) > 5) return "IDENTITY_MISMATCH|Creation time does not match original process instance anchor";',
    '      if (!string.IsNullOrEmpty(expSid)) {',
    '        string actualSid = "";',
    '        IntPtr hTok;',
    '        if (!OpenProcessToken(h, 0x0008, out hTok)) return "INSPECTION_FAILED|OpenProcessToken failed";',
    '        try {',
    '          int tLen = 0; GetTokenInformation(hTok, 1, IntPtr.Zero, 0, out tLen);',
    '          if (tLen <= 0) return "INSPECTION_FAILED|GetTokenInformation size failed";',
    '          IntPtr tBuf = Marshal.AllocHGlobal(tLen);',
    '          try {',
    '            if (!GetTokenInformation(hTok, 1, tBuf, tLen, out tLen)) return "INSPECTION_FAILED|GetTokenInformation failed";',
    '            actualSid = new SecurityIdentifier(Marshal.ReadIntPtr(tBuf, 0)).Value;',
    '          } finally { Marshal.FreeHGlobal(tBuf); }',
    '        } finally { CloseHandle(hTok); }',
    '        if (actualSid != expSid) return "IDENTITY_MISMATCH|Owner SID mismatch";',
    '      }',
    '      int ret = 0; NtQueryInformationProcess(h, 60, IntPtr.Zero, 0, out ret);',
    '      if (ret <= 0) return "INSPECTION_FAILED|NtQueryInformationProcess size failed";',
    '      IntPtr cBuf = Marshal.AllocHGlobal(ret);',
    '      string cmd = "";',
    '      try {',
    '        if (NtQueryInformationProcess(h, 60, cBuf, ret, out ret) != 0) return "INSPECTION_FAILED|NtQueryInformationProcess failed";',
    '        ushort ulen = (ushort)Marshal.ReadInt16(cBuf, 0);',
    '        IntPtr uptr = Marshal.ReadIntPtr(cBuf, IntPtr.Size);',
    '        cmd = (ulen > 0 && uptr != IntPtr.Zero) ? Marshal.PtrToStringUni(uptr, ulen / 2).ToLowerInvariant() : "";',
    '      } finally { Marshal.FreeHGlobal(cBuf); }',
    '      if (string.IsNullOrEmpty(cmd) || (!cmd.Contains(expScript) && !cmd.Contains(expScriptRes))) return "IDENTITY_MISMATCH|CommandLine mismatch";',
    '      uint preWait = WaitForSingleObject(h, 0);',
    '      if (preWait == 0) return "NOT_FOUND|";',
    '      if (!TerminateProcess(h, 1)) {',
    '        uint afterFailWait = WaitForSingleObject(h, 0);',
    '        if (afterFailWait == 0) return "NOT_FOUND|";',
    '        return "TERMINATE_FAILED|" + Marshal.GetLastWin32Error();',
    '      }',
    '      uint w = WaitForSingleObject(h, (uint)timeoutMs);',
    '      if (w == 0) return "TERMINATED_VERIFIED|";',
    '      if (w == 258) return "CLEANUP_TIMEOUT|";',
    '      return "CLEANUP_TIMEOUT|WaitForSingleObject=" + w;',
    '    } finally { CloseHandle(h); }',
    '  }',
    '}',
    '"@',
    '$res = [GovHandleTerminator]::Run([int]$cfg.pid, [string]$cfg.expectedExe, [string]$cfg.expectedScript, [string]$cfg.expectedScriptResolved, [string]$cfg.expectedSid, [long]$cfg.spawnedAtMs, [string]$cfg.initialCreationDate, [int]$cfg.creationToleranceMs, [int]$cfg.cleanupTimeoutMs)',
    'Write-Output $res',
  ].join('\n');

  try {
    const out = await new Promise((resolve, reject) => {
      const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        try { ps.kill('SIGKILL'); } catch {}
        reject(new Error('Handle-bound probe cleanup PowerShell helper timed out.'));
      }, boundedTimeout + 6000);
      ps.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
      ps.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
      ps.on('error', (err) => { clearTimeout(timer); reject(err); });
      ps.on('exit', (code) => {
        clearTimeout(timer);
        if (code !== 0 && !stdout.trim()) {
          reject(new Error(stderr.trim() || `PowerShell exited with code ${code}`));
        } else {
          resolve(stdout.trim());
        }
      });
      ps.stdin.end(JSON.stringify(payload) + '\n');
    });

    const [status, detail = ''] = String(out || '').split('|');
    if (status === 'TERMINATED_VERIFIED' || status === 'NOT_FOUND') {
      return { ok: true, status };
    }
    if (status === 'IDENTITY_UNVERIFIED') {
      return { ok: false, status: 'IDENTITY_UNVERIFIED', code: 'PROCESS_IDENTITY_UNVERIFIED', error: detail || 'Original process instance anchor unavailable.' };
    }
    if (status === 'IDENTITY_MISMATCH') {
      return { ok: false, status: 'IDENTITY_MISMATCH', code: 'PROCESS_IDENTITY_MISMATCH', error: detail || 'Handle-bound identity mismatch.' };
    }
    if (status === 'HANDLE_OPEN_FAILED') {
      return { ok: false, status: 'HANDLE_OPEN_FAILED', code: 'PROCESS_HANDLE_OPEN_FAILED', error: `OpenProcess failed (${detail}).` };
    }
    if (status === 'TERMINATE_FAILED') {
      return { ok: false, status: 'TERMINATE_FAILED', code: 'PROBE_TERMINATE_FAILED', error: `TerminateProcess failed (${detail}).` };
    }
    if (status === 'CLEANUP_TIMEOUT') {
      return { ok: false, status: 'CLEANUP_TIMEOUT', code: 'PROBE_CLEANUP_TIMEOUT', error: `Process did not signal exit within ${boundedTimeout} ms.` };
    }
    return {
      ok: false,
      status: 'UNVERIFIED',
      code: 'PROCESS_INSPECTION_FAILED',
      error: redactString(detail || out || 'Handle-bound process verification failed.'),
    };
  } catch (err) {
    return {
      ok: false,
      status: 'UNVERIFIED',
      code: 'PROCESS_INSPECTION_FAILED',
      error: redactString((err && err.message) || 'Handle-bound cleanup helper failed.'),
    };
  }
}

async function drainChildStreams(child, maxWaitMs = 250) {
  if (!child) return;
  const streams = [child.stdout, child.stderr].filter(Boolean);
  if (streams.length === 0) return;

  await Promise.race([
    Promise.all(streams.map((s) => new Promise((resolve) => {
      if (s.destroyed || s.readableEnded) {
        resolve();
        return;
      }
      const done = () => resolve();
      s.once('end', done);
      s.once('close', done);
      s.once('error', done);
      try { s.resume(); } catch { resolve(); }
    }))),
    new Promise((resolve) => setTimeout(resolve, maxWaitMs)),
  ]);

  for (const s of streams) {
    try {
      if (!s.destroyed) s.destroy();
    } catch {}
  }
}

function waitForNaturalExit(child, waitMs = 150) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      child.removeListener('exit', onExit);
      resolve(child.exitCode !== null || child.signalCode !== null);
    }, waitMs);
    function onExit() {
      clearTimeout(t);
      resolve(true);
    }
    child.once('exit', onExit);
  });
}

async function cleanupProbeChild(child, identityRecord, deps = {}) {
  const cleanupTimeoutMs = Number.isInteger(deps.cleanupTimeoutMs) && deps.cleanupTimeoutMs > 0
    ? deps.cleanupTimeoutMs
    : DEFAULT_CLEANUP_TIMEOUT_MS;

  if (!child || !identityRecord || !Number.isInteger(identityRecord.pid) || identityRecord.pid <= 0) {
    await drainChildStreams(child, 100);
    return { ok: true, status: 'NO_PID' };
  }

  // If ChildProcess handle already reported exit, never call OS-level termination (prevents PID reuse targeting).
  if (child.exitCode !== null || child.signalCode !== null) {
    await drainChildStreams(child, 150);
    return { ok: true, status: 'EXITED_NATURALLY' };
  }

  // When an explicit handle-opener is injected (for deterministic TOCTOU/handle tests),
  // bind open -> query -> verify -> terminate -> wait -> close to that single handle object.
  if (typeof deps.openProcessHandleFn === 'function') {
    let handle;
    try {
      handle = await deps.openProcessHandleFn(identityRecord.pid);
    } catch (err) {
      await drainChildStreams(child, 100);
      return {
        ok: false,
        status: 'HANDLE_OPEN_FAILED',
        code: 'PROCESS_HANDLE_OPEN_FAILED',
        error: redactString((err && err.message) || 'Failed to open process handle.'),
      };
    }

    if (!handle || handle.status === 'NOT_FOUND') {
      await drainChildStreams(child, 150);
      return { ok: true, status: 'NOT_FOUND' };
    }
    if (handle.status !== 'OPENED') {
      await drainChildStreams(child, 100);
      return {
        ok: false,
        status: 'HANDLE_OPEN_FAILED',
        code: 'PROCESS_HANDLE_OPEN_FAILED',
        error: redactString(handle.error || 'Failed to open process handle.'),
      };
    }

    try {
      let proc;
      try {
        proc = await handle.queryIdentity();
      } catch (err) {
        await drainChildStreams(child, 100);
        return {
          ok: false,
          status: 'UNVERIFIED',
          code: 'PROCESS_INSPECTION_FAILED',
          error: redactString((err && err.message) || 'Handle identity query failed.'),
        };
      }

      if (!proc || proc.status !== 'FOUND') {
        await drainChildStreams(child, 100);
        return {
          ok: false,
          status: 'UNVERIFIED',
          code: 'PROCESS_INSPECTION_FAILED',
          error: redactString((proc && proc.error) || 'Handle identity query did not confirm process.'),
        };
      }

      const verified = verifyProbeProcessIdentity(proc, identityRecord);
      if (!verified.ok) {
        await drainChildStreams(child, 100);
        return {
          ok: false,
          status: 'IDENTITY_MISMATCH',
          code: verified.code,
          error: verified.reason,
        };
      }

      const termRes = await handle.terminateAndWait(cleanupTimeoutMs);
      await drainChildStreams(child, 200);
      if (!termRes || termRes.ok !== true) {
        return {
          ok: false,
          status: (termRes && termRes.status) || 'CLEANUP_TIMEOUT',
          code: (termRes && termRes.code) || 'PROBE_CLEANUP_TIMEOUT',
          error: redactString((termRes && termRes.error) || `Process handle did not signal exit within ${cleanupTimeoutMs} ms.`),
        };
      }
      return { ok: true, status: termRes.status || 'TERMINATED_VERIFIED' };
    } finally {
      try {
        if (typeof handle.close === 'function') await handle.close();
      } catch {}
    }
  }

  // Production Windows path: single atomic Win32 OpenProcess -> query through handle -> verify -> TerminateProcess(h) -> WaitForSingleObject(h) -> CloseHandle(h).
  const res = await defaultHandleVerifyAndTerminateWindows(identityRecord, cleanupTimeoutMs);
  await drainChildStreams(child, 200);
  return res;
}

function spawnWithWin32Anchor(exePath, args = [], spawnOptions = {}) {
  const anchorTimeoutMs = Number.isInteger(spawnOptions.anchorTimeoutMs) && spawnOptions.anchorTimeoutMs > 0
    ? spawnOptions.anchorTimeoutMs
    : 5000;
  const resolvedExe = path.resolve(exePath);
  const scriptArgs = Array.isArray(args) ? args : [];
  const cmdLine = [`"${resolvedExe}"`, ...scriptArgs.map((a) => `"${String(a).replace(/"/g, '\\"')}"`)].join(' ');
  const cwd = spawnOptions.cwd ? path.resolve(spawnOptions.cwd) : path.dirname(resolvedExe);

  const pipeShortName = `gov-probe-anchor-${process.pid}-${crypto.randomUUID()}`;
  const pipePath = `\\\\.\\pipe\\${pipeShortName}`;

  const pipeB64 = Buffer.from(pipeShortName, 'utf8').toString('base64');
  const exeB64 = Buffer.from(resolvedExe, 'utf8').toString('base64');
  const cmdB64 = Buffer.from(cmdLine, 'utf8').toString('base64');
  const cwdB64 = Buffer.from(cwd, 'utf8').toString('base64');

  const psScript = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.IO;',
    'using System.IO.Pipes;',
    'using System.Runtime.InteropServices;',
    'using System.Text;',
    'public class GovSpawnAnchor {',
    '  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]',
    '  public struct STARTUPINFO {',
    '    public int cb;',
    '    public string lpReserved;',
    '    public string lpDesktop;',
    '    public string lpTitle;',
    '    public int dwX; public int dwY; public int dwXSize; public int dwYSize;',
    '    public int dwXCountChars; public int dwYCountChars; public int dwFillAttribute;',
    '    public int dwFlags;',
    '    public short wShowWindow; public short cbReserved2;',
    '    public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;',
    '  }',
    '  [StructLayout(LayoutKind.Sequential)]',
    '  public struct PROCESS_INFORMATION {',
    '    public IntPtr hProcess; public IntPtr hThread; public int dwProcessId; public int dwThreadId;',
    '  }',
    '  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]',
    '  public static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr GetStdHandle(int nStdHandle);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern int GetProcessId(IntPtr h);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetProcessTimes(IntPtr h, out long ct, out long et, out long kt, out long ut);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern uint ResumeThread(IntPtr hThread);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern uint WaitForSingleObject(IntPtr h, uint ms);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetExitCodeProcess(IntPtr h, out int code);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool TerminateProcess(IntPtr h, uint code);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool CloseHandle(IntPtr h);',
    '  public static int Run(string pipeName, string exe, string cmdLine, string cwd) {',
    '    var si = new STARTUPINFO();',
    '    si.cb = Marshal.SizeOf(typeof(STARTUPINFO));',
    '    si.dwFlags = 0x00000100;',
    '    si.hStdInput = GetStdHandle(-10);',
    '    si.hStdOutput = GetStdHandle(-11);',
    '    si.hStdError = GetStdHandle(-12);',
    '    PROCESS_INFORMATION pi;',
    '    var sbCmd = new StringBuilder(cmdLine);',
    '    if (!CreateProcessW(exe, sbCmd, IntPtr.Zero, IntPtr.Zero, true, 0x00000004u | 0x08000000u, IntPtr.Zero, cwd, ref si, out pi)) {',
    '      Console.Error.WriteLine("CreateProcessW failed: " + Marshal.GetLastWin32Error());',
    '      return 127;',
    '    }',
    '    try {',
    '      int pid = GetProcessId(pi.hProcess);',
    '      long ct, et, kt, ut;',
    '      if (pid <= 0 || !GetProcessTimes(pi.hProcess, out ct, out et, out kt, out ut)) {',
    '        TerminateProcess(pi.hProcess, 1);',
    '        Console.Error.WriteLine("GetProcessTimes failed: " + Marshal.GetLastWin32Error());',
    '        return 126;',
    '      }',
    '      string ctIso = DateTime.FromFileTimeUtc(ct).ToString("o");',
    '      using (var client = new NamedPipeClientStream(".", pipeName, PipeDirection.Out)) {',
    '        client.Connect(3000);',
    '        byte[] msg = Encoding.UTF8.GetBytes("ANCHOR|" + pid + "|" + ctIso + "\\n");',
    '        client.Write(msg, 0, msg.Length);',
    '        client.Flush();',
    '      }',
    '      if (ResumeThread(pi.hThread) == 0xFFFFFFFFu) {',
    '        TerminateProcess(pi.hProcess, 1);',
    '        Console.Error.WriteLine("ResumeThread failed: " + Marshal.GetLastWin32Error());',
    '        return 125;',
    '      }',
    '      CloseHandle(pi.hThread); pi.hThread = IntPtr.Zero;',
    '      WaitForSingleObject(pi.hProcess, 0xFFFFFFFFu);',
    '      int code = 0;',
    '      GetExitCodeProcess(pi.hProcess, out code);',
    '      return code;',
    '    } catch (Exception ex) {',
    '      try { TerminateProcess(pi.hProcess, 1); } catch {}',
    '      Console.Error.WriteLine(ex.Message);',
    '      return 124;',
    '    } finally {',
    '      if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);',
    '      if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);',
    '    }',
    '  }',
    '}',
    '"@',
    `$pipe = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${pipeB64}'))`,
    `$exe = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${exeB64}'))`,
    `$cmd = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${cmdB64}'))`,
    `$cwd = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${cwdB64}'))`,
    '$ec = [GovSpawnAnchor]::Run($pipe, $exe, $cmd, $cwd)',
    'exit $ec',
  ].join('\n');

  return new Promise((resolve) => {
    let settled = false;
    let wrapper = null;
    let pipeServer = null;
    let anchorErr = '';

    const cleanupPipe = () => {
      if (pipeServer) {
        try { pipeServer.close(); } catch {}
        pipeServer = null;
      }
    };

    const fail = (errMsg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupPipe();
      if (wrapper && wrapper.exitCode === null && wrapper.signalCode === null) {
        try { wrapper.kill('SIGKILL'); } catch {}
      }
      resolve({
        ok: false,
        code: 'SPAWN_ANCHOR_FAILED',
        error: redactString(errMsg || 'Failed to capture spawn-bound Win32 process anchor.'),
      });
    };

    const timer = setTimeout(() => {
      fail(`Win32 spawn-bound anchor timed out after ${anchorTimeoutMs} ms.`);
    }, anchorTimeoutMs);

    pipeServer = net.createServer((socket) => {
      let buf = '';
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl === -1) return;
        const line = buf.slice(0, nl).trim();
        try { socket.destroy(); } catch {}
        const parts = line.split('|');
        const parsedPid = Number.parseInt(parts[1] || '', 10);
        const parsedCt = parts[2] || '';
        if (parts[0] !== 'ANCHOR' || !Number.isInteger(parsedPid) || parsedPid <= 0 || !parsedCt || Number.isNaN(Date.parse(parsedCt))) {
          fail('Malformed Win32 spawn-bound anchor payload.');
          return;
        }
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupPipe();
        resolve({
          ok: true,
          child: wrapper,
          pid: parsedPid,
          initialCreationDate: parsedCt,
          spawnedAtMs: Date.now(),
        });
      });
      socket.on('error', () => {});
    });

    pipeServer.on('error', (err) => {
      fail(err.message || 'Anchor Named Pipe error.');
    });

    pipeServer.listen(pipePath, () => {
      try {
        wrapper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
          cwd,
          env: spawnOptions.env,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (spawnErr) {
        fail(spawnErr.message || 'Failed to launch Win32 anchor wrapper.');
        return;
      }

      if (wrapper.stderr) {
        wrapper.stderr.on('data', (d) => {
          if (!settled && anchorErr.length < 1024) {
            anchorErr += d.toString('utf8');
          }
        });
      }
      wrapper.on('error', (err) => {
        fail(err.message || 'Win32 anchor wrapper process error.');
      });
      wrapper.on('exit', (code) => {
        if (!settled) {
          fail(anchorErr.trim() || `Win32 anchor wrapper exited with code ${code} before delivering spawn anchor.`);
        }
      });
    });
  });
}

function createBridgeProbes(options = {}) {
  const brokerPort = Number.isInteger(options.brokerPort)
    ? options.brokerPort
    : Number(process.env.BROKER_PORT || 5761);
  const credentialDir = options.credentialDir
    ? path.resolve(options.credentialDir)
    : getDefaultCredentialDir();
  const nodeExecutable = path.resolve(options.nodeExecutable || process.execPath);
  const mcpEntryScript = path.resolve(
    options.mcpEntryScript || path.join(__dirname, '..', '..', 'broker', 'src', 'broker-mcp.js')
  );
  const hostEntryScript = path.resolve(
    options.hostEntryScript || path.join(__dirname, '..', '..', 'extension-host', 'src', 'host.js')
  );
  const probeTimeoutMs = Number.isInteger(options.probeTimeoutMs) && options.probeTimeoutMs > 0
    ? options.probeTimeoutMs
    : DEFAULT_PROBE_TIMEOUT_MS;
  const cleanupTimeoutMs = Number.isInteger(options.cleanupTimeoutMs) && options.cleanupTimeoutMs > 0
    ? options.cleanupTimeoutMs
    : DEFAULT_CLEANUP_TIMEOUT_MS;
  const maxCaptureBytes = Number.isInteger(options.maxCaptureBytes) && options.maxCaptureBytes > 0
    ? options.maxCaptureBytes
    : DEFAULT_MAX_CAPTURE_BYTES;

  const unprotectFn = typeof options.unprotectFn === 'function' ? options.unprotectFn : dpapiUnprotect;
  const inspectRoleFn = typeof options.inspectRoleCredentialFn === 'function'
    ? options.inspectRoleCredentialFn
    : inspectRoleCredential;
  const readRoleFn = typeof options.readRoleFn === 'function'
    ? options.readRoleFn
    : readAndDecryptRoleFile;
  const inspectEdgeNmFn = typeof options.inspectEdgeNativeMessagingFn === 'function'
    ? options.inspectEdgeNativeMessagingFn
    : () => winInspect.inspectEdgeNativeMessaging(options.edgeInspectOptions);
  const spawnFn = typeof options.spawnFn === 'function' ? options.spawnFn : null;
  const spawnAnchoredProbeFn = typeof options.spawnAnchoredProbeFn === 'function'
    ? options.spawnAnchoredProbeFn
    : (spawnFn
      ? async (exe, args, opts) => {
          const ch = spawnFn(exe, args, {
            cwd: opts.cwd,
            env: opts.env,
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          return {
            ok: Boolean(ch),
            child: ch,
            pid: ch && ch.pid,
            initialCreationDate: null,
            spawnedAtMs: Date.now(),
          };
        }
      : (process.platform === 'win32'
        ? spawnWithWin32Anchor
        : async (exe, args, opts) => {
            const ch = spawn(exe, args, {
              cwd: opts.cwd,
              env: opts.env,
              windowsHide: true,
              stdio: ['pipe', 'pipe', 'pipe'],
            });
            return {
              ok: Boolean(ch),
              child: ch,
              pid: ch && ch.pid,
              initialCreationDate: null,
              spawnedAtMs: Date.now(),
            };
          }));
  const getCurrentUserSidFn = typeof options.getCurrentUserSidFn === 'function'
    ? options.getCurrentUserSidFn
    : winInspect.getCurrentUserSid;
  const openProcessHandleFn = typeof options.openProcessHandleFn === 'function'
    ? options.openProcessHandleFn
    : null;

  let cachedOwnerSid = null;
  async function resolveOwnerSid() {
    if (cachedOwnerSid !== null) return cachedOwnerSid;
    try {
      const sid = await getCurrentUserSidFn();
      cachedOwnerSid = typeof sid === 'string' && sid.trim() ? sid.trim() : '';
    } catch {
      cachedOwnerSid = '';
    }
    return cachedOwnerSid;
  }

  async function loadValidatedRoleToken(role) {
    const filePath = getRoleCredentialPath(role, credentialDir);
    const meta = await inspectRoleFn(role, { dir: credentialDir, filePath });
    if (!meta || !meta.ok) {
      return {
        ok: false,
        code: (meta && meta.code) || 'CREDENTIAL_ERROR',
        error: redactString((meta && meta.error) || `DPAPI ${role} credential check failed.`),
      };
    }
    try {
      const token = await readRoleFn(role, filePath, unprotectFn);
      if (typeof token !== 'string' || !token.trim()) {
        return {
          ok: false,
          code: 'CREDENTIAL_EMPTY',
          error: `DPAPI ${role} credential decrypted to an empty value.`,
        };
      }
      return { ok: true, token: token.trim(), filePath };
    } catch (err) {
      return {
        ok: false,
        code: (err && err.code) || 'CREDENTIAL_ERROR',
        error: redactString((err && err.message) || `Failed to decrypt ${role} DPAPI credential.`),
      };
    }
  }

  async function runDefaultMcpStdioProbe(workerToken) {
    const expectedOwnerSid = await resolveOwnerSid();
    const env = buildBaseChildEnv(brokerPort);
    env.BROKER_API_TOKEN = workerToken;

    const spawnRes = await spawnAnchoredProbeFn(nodeExecutable, [mcpEntryScript], {
      cwd: path.dirname(mcpEntryScript),
      env,
      anchorTimeoutMs: Math.max(probeTimeoutMs, 8000),
    });
    if (!spawnRes || !spawnRes.ok || !spawnRes.child) {
      return {
        ok: false,
        state: 'ERROR',
        code: (spawnRes && spawnRes.code) || 'SPAWN_ANCHOR_FAILED',
        error: redactString((spawnRes && spawnRes.error) || 'Failed to capture spawn-bound MCP process anchor.'),
        cleanup: {
          ok: false,
          status: 'IDENTITY_UNVERIFIED',
          code: 'PROCESS_IDENTITY_UNVERIFIED',
          error: redactString((spawnRes && spawnRes.error) || 'Spawn-bound anchor unavailable.'),
        },
      };
    }

    const child = spawnRes.child;
    const identityRecord = {
      pid: Number.isInteger(spawnRes.pid) ? spawnRes.pid : child.pid,
      expectedExecutablePath: nodeExecutable,
      expectedScriptPath: mcpEntryScript,
      expectedOwnerSid: expectedOwnerSid || null,
      spawnedAtMs: Number(spawnRes.spawnedAtMs) || Date.now(),
      initialCreationDate: typeof spawnRes.initialCreationDate === 'string' && spawnRes.initialCreationDate
        ? spawnRes.initialCreationDate
        : null,
    };

    let stdoutBuf = '';
    let stderrBuf = '';
    let capturedBytes = 0;
    const pending = new Map();
    let settled = false;

    const finish = (resolve, result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const probeResult = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        finish(resolve, {
          ok: false,
          state: 'ERROR',
          code: 'MCP_PROBE_TIMEOUT',
          error: `MCP stdio probe timed out after ${probeTimeoutMs} ms.`,
        });
      }, probeTimeoutMs);

      const fail = (code, msg) => {
        clearTimeout(timer);
        finish(resolve, { ok: false, state: 'ERROR', code, error: redactString(msg) });
      };

      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          const text = chunk.toString('utf8');
          if (stderrBuf.length < maxCaptureBytes) {
            stderrBuf += text.slice(0, maxCaptureBytes - stderrBuf.length);
          }
        });
      }

      if (child.stdout) {
        child.stdout.on('data', (chunk) => {
          capturedBytes += chunk.length;
          if (capturedBytes > maxCaptureBytes) {
            fail('MCP_OUTPUT_OVERFLOW', 'MCP probe stdout exceeded bounded capture limit.');
            return;
          }
          stdoutBuf += chunk.toString('utf8');
          let idx;
          while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
            const line = stdoutBuf.slice(0, idx).trim();
            stdoutBuf = stdoutBuf.slice(idx + 1);
            if (!line) continue;
            let parsed;
            try {
              parsed = JSON.parse(line);
            } catch {
              fail('MCP_MALFORMED_RESPONSE', 'MCP probe received invalid JSON-RPC line.');
              return;
            }
            if (!parsed || parsed.jsonrpc !== '2.0' || !Object.hasOwn(parsed, 'id')) {
              fail('MCP_MALFORMED_RESPONSE', 'MCP probe received non-JSON-RPC 2.0 response.');
              return;
            }
            const waiter = pending.get(parsed.id);
            if (waiter) {
              pending.delete(parsed.id);
              waiter(parsed);
            }
          }
        });
      }

      child.on('error', (err) => {
        fail('MCP_SPAWN_ERROR', err.message || 'Failed to spawn broker-mcp.js.');
      });

      child.on('exit', (code, signal) => {
        if (!settled) {
          fail(
            'MCP_EARLY_EXIT',
            `broker-mcp.js exited before probe completed (code=${code}, signal=${signal})${stderrBuf ? `: ${stderrBuf}` : ''}`
          );
        }
      });

      const sendRpc = (id, method, params) => new Promise((resRpc) => {
        pending.set(id, resRpc);
        try {
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        } catch (writeErr) {
          pending.delete(id);
          fail('MCP_WRITE_ERROR', writeErr.message || 'Failed to write to broker-mcp.js stdin.');
        }
      });

      (async () => {
        const initRes = await sendRpc(1, 'initialize', {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'governance-mcp-probe', version: '1.0.0' },
        });
        if (settled) return;
        if (!initRes || initRes.error || !initRes.result || initRes.result.serverInfo?.name !== 'broker-mcp') {
          fail('MCP_INIT_FAILED', initRes?.error?.message || 'MCP initialize handshake failed.');
          return;
        }

        try {
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`);
        } catch {}

        const listRes = await sendRpc(2, 'tools/list', {});
        if (settled) return;
        const tools = listRes?.result?.tools;
        if (!Array.isArray(tools) || !tools.some((t) => t && t.name === 'broker_task_state')) {
          fail('MCP_TOOLS_LIST_FAILED', listRes?.error?.message || 'MCP tools/list did not expose broker_task_state.');
          return;
        }

        const callRes = await sendRpc(3, 'tools/call', { name: 'broker_task_state', arguments: {} });
        if (settled) return;
        if (!callRes || callRes.error || !callRes.result || callRes.result.isError === true) {
          fail('MCP_TOOL_CALL_FAILED', callRes?.error?.message || 'MCP broker_task_state call failed.');
          return;
        }

        clearTimeout(timer);
        finish(resolve, {
          ok: true,
          state: 'READY',
          code: null,
          error: null,
          details: {
            protocolVersion: initRes.result.protocolVersion,
            serverName: initRes.result.serverInfo.name,
            toolCount: tools.length,
            brokerTaskStateOk: true,
          },
        });
        try { child.stdin.end(); } catch {}
      })();
    });

    if (probeResult.ok) {
      await waitForNaturalExit(child, 200);
    }
    const cleanup = await cleanupProbeChild(child, identityRecord, {
      openProcessHandleFn,
      cleanupTimeoutMs,
    });
    if (!cleanup.ok) {
      if (probeResult.ok) {
        return {
          ok: false,
          state: 'ERROR',
          code: cleanup.code || 'PROBE_CLEANUP_FAILED',
          error: redactString(cleanup.error || 'MCP probe cleanup verification failed.'),
          cleanup,
        };
      }
      return { ...probeResult, cleanup };
    }
    return probeResult;
  }

  async function runDefaultHostStdioProbe() {
    const expectedOwnerSid = await resolveOwnerSid();
    const env = buildBaseChildEnv(brokerPort);
    env.LOCALAPPDATA = resolveHostLocalAppData(credentialDir);

    const spawnRes = await spawnAnchoredProbeFn(nodeExecutable, [hostEntryScript], {
      cwd: path.dirname(hostEntryScript),
      env,
      anchorTimeoutMs: Math.max(probeTimeoutMs, 8000),
    });
    if (!spawnRes || !spawnRes.ok || !spawnRes.child) {
      return {
        ok: false,
        state: 'ERROR',
        code: (spawnRes && spawnRes.code) || 'SPAWN_ANCHOR_FAILED',
        error: redactString((spawnRes && spawnRes.error) || 'Failed to capture spawn-bound Host process anchor.'),
        cleanup: {
          ok: false,
          status: 'IDENTITY_UNVERIFIED',
          code: 'PROCESS_IDENTITY_UNVERIFIED',
          error: redactString((spawnRes && spawnRes.error) || 'Spawn-bound anchor unavailable.'),
        },
      };
    }

    const child = spawnRes.child;
    const identityRecord = {
      pid: Number.isInteger(spawnRes.pid) ? spawnRes.pid : child.pid,
      expectedExecutablePath: nodeExecutable,
      expectedScriptPath: hostEntryScript,
      expectedOwnerSid: expectedOwnerSid || null,
      spawnedAtMs: Number(spawnRes.spawnedAtMs) || Date.now(),
      initialCreationDate: typeof spawnRes.initialCreationDate === 'string' && spawnRes.initialCreationDate
        ? spawnRes.initialCreationDate
        : null,
    };

    const decoder = createFrameDecoder({ maxInboundBytes: maxCaptureBytes });
    let stderrBuf = '';
    let capturedBytes = 0;
    let settled = false;

    const finish = (resolve, result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const probeResult = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        finish(resolve, {
          ok: false,
          state: 'ERROR',
          code: 'HOST_PROBE_TIMEOUT',
          error: `Extension Host stdio probe timed out after ${probeTimeoutMs} ms.`,
        });
      }, probeTimeoutMs);

      const fail = (code, msg) => {
        clearTimeout(timer);
        finish(resolve, { ok: false, state: 'ERROR', code, error: redactString(msg) });
      };

      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          const text = chunk.toString('utf8');
          if (stderrBuf.length < maxCaptureBytes) {
            stderrBuf += text.slice(0, maxCaptureBytes - stderrBuf.length);
          }
        });
      }

      if (child.stdout) {
        child.stdout.on('data', (chunk) => {
          capturedBytes += chunk.length;
          if (capturedBytes > maxCaptureBytes) {
            fail('HOST_OUTPUT_OVERFLOW', 'Host probe stdout exceeded bounded capture limit.');
            return;
          }
          const frames = decoder.push(chunk);
          for (const item of frames) {
            if (!item.ok) {
              fail(item.error?.code || 'HOST_MALFORMED_FRAME', item.error?.message || 'Malformed Native Messaging frame.');
              return;
            }
            const msg = item.value;
            if (!msg || typeof msg !== 'object' || msg.id !== 1 || msg.op !== 'health') {
              fail('HOST_MALFORMED_RESPONSE', 'Host probe received unexpected Native Messaging response.');
              return;
            }
            if (msg.ok !== true || !msg.data || msg.data.ok !== true) {
              fail(
                msg.error?.code || 'HOST_HEALTH_FAILED',
                msg.error?.message || 'Extension Host health operation failed.'
              );
              return;
            }
            clearTimeout(timer);
            finish(resolve, {
              ok: true,
              state: 'READY',
              code: null,
              error: null,
              details: {
                op: 'health',
                brokerOk: msg.data.ok === true,
                paused: Boolean(msg.data.paused),
              },
            });
            try { child.stdin.end(); } catch {}
            return;
          }
        });
      }

      child.on('error', (err) => {
        fail('HOST_SPAWN_ERROR', err.message || 'Failed to spawn host.js.');
      });

      child.on('exit', (code, signal) => {
        if (!settled) {
          fail(
            'HOST_EARLY_EXIT',
            `host.js exited before probe completed (code=${code}, signal=${signal})${stderrBuf ? `: ${stderrBuf}` : ''}`
          );
        }
      });

      try {
        const frame = encodeMessage({ id: 1, op: 'health' });
        child.stdin.write(frame);
      } catch (writeErr) {
        fail('HOST_WRITE_ERROR', writeErr.message || 'Failed to write framed health request to host.js.');
      }
    });

    if (probeResult.ok) {
      await waitForNaturalExit(child, 200);
    }
    const cleanup = await cleanupProbeChild(child, identityRecord, {
      openProcessHandleFn,
      cleanupTimeoutMs,
    });
    if (!cleanup.ok) {
      if (probeResult.ok) {
        return {
          ok: false,
          state: 'ERROR',
          code: cleanup.code || 'PROBE_CLEANUP_FAILED',
          error: redactString(cleanup.error || 'Extension Host probe cleanup verification failed.'),
          cleanup,
        };
      }
      return { ...probeResult, cleanup };
    }
    return probeResult;
  }

  async function probeMcpBridge({ brokerStatus } = {}) {
    if (!isBrokerHealthy(brokerStatus)) {
      return {
        ok: false,
        state: 'DEGRADED',
        code: 'BROKER_UNAVAILABLE',
        error: 'Broker is not running and healthy; MCP bridge probe aborted fail-closed.',
        details: null,
      };
    }

    const cred = typeof options.loadWorkerTokenFn === 'function'
      ? await options.loadWorkerTokenFn()
      : await loadValidatedRoleToken('worker');
    if (!cred || !cred.ok) {
      return {
        ok: false,
        state: 'ERROR',
        code: (cred && cred.code) || 'CREDENTIAL_ERROR',
        error: redactString((cred && cred.error) || 'Worker DPAPI credential unavailable.'),
        details: null,
      };
    }

    if (typeof options.runMcpProbeFn === 'function') {
      return options.runMcpProbeFn({ brokerPort, workerToken: cred.token, brokerStatus });
    }
    return runDefaultMcpStdioProbe(cred.token);
  }

  async function probeExtensionBridge({ brokerStatus } = {}) {
    let nm;
    try {
      nm = await inspectEdgeNmFn();
    } catch (err) {
      return {
        ok: false,
        state: 'UNKNOWN',
        code: 'EDGE_REGISTRY_UNREADABLE',
        error: redactString((err && err.message) || 'Edge Native Messaging inspection failed.'),
        details: null,
      };
    }

    if (!nm || nm.status === 'UNKNOWN') {
      return {
        ok: false,
        state: 'UNKNOWN',
        code: 'EDGE_REGISTRY_UNREADABLE',
        error: redactString((nm && nm.detail) || 'Edge Native Messaging registry inspection unavailable.'),
        details: { registryStatus: nm ? nm.registryStatus : 'UNKNOWN' },
      };
    }

    if (nm.status !== 'REGISTERED_VALID') {
      return {
        ok: false,
        state: 'DEGRADED',
        code: nm.status,
        error: redactString(nm.detail || `Edge Native Messaging invalid (${nm.status}).`),
        details: {
          registryStatus: nm.registryStatus,
          manifestExists: nm.manifestExists,
          extensionIdConsistent: nm.extensionIdConsistent,
          launcherExists: nm.launcherExists,
        },
      };
    }

    if (!isBrokerHealthy(brokerStatus)) {
      return {
        ok: false,
        state: 'DEGRADED',
        code: 'BROKER_UNAVAILABLE',
        error: 'Broker is not running and healthy; Extension Host probe aborted fail-closed.',
        details: { registryStatus: nm.status },
      };
    }

    const cred = typeof options.loadPetTokenFn === 'function'
      ? await options.loadPetTokenFn()
      : await loadValidatedRoleToken('pet');
    if (!cred || !cred.ok) {
      return {
        ok: false,
        state: 'ERROR',
        code: (cred && cred.code) || 'CREDENTIAL_ERROR',
        error: redactString((cred && cred.error) || 'Pet DPAPI credential unavailable.'),
        details: null,
      };
    }

    if (typeof options.runHostProbeFn === 'function') {
      return options.runHostProbeFn({ brokerPort, petToken: cred.token, brokerStatus, nm });
    }
    return runDefaultHostStdioProbe();
  }

  return {
    probeMcpBridge,
    probeExtensionBridge,
  };
}

module.exports = {
  createBridgeProbes,
  cleanupProbeChild,
  verifyProbeProcessIdentity,
  spawnWithWin32Anchor,
};
