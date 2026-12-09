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

function parseExactPidMessage(line, expectedType, expectedPid) {
  if (typeof line !== 'string') return false;
  const parts = line.split('|');
  if (parts.length !== 2) return false;
  if (parts[0] !== expectedType) return false;
  if (!/^\d+$/.test(parts[1])) return false;
  return Number(parts[1]) === expectedPid;
}

function spawnWithWin32Anchor(exePath, args = [], spawnOptions = {}) {
  const anchorTimeoutMs = Number.isInteger(spawnOptions.anchorTimeoutMs) && spawnOptions.anchorTimeoutMs > 0
    ? spawnOptions.anchorTimeoutMs
    : 5000;
  const cleanupTimeoutMs = Number.isInteger(spawnOptions.cleanupTimeoutMs) && spawnOptions.cleanupTimeoutMs > 0
    ? spawnOptions.cleanupTimeoutMs
    : 4000;
  const rawCommitTimeout = Number.isInteger(spawnOptions.commitTimeoutMs) && spawnOptions.commitTimeoutMs > 0
    ? spawnOptions.commitTimeoutMs
    : 2000;
  const commitTimeoutMs = Math.max(200, Math.min(5000, rawCommitTimeout));
  const resolvedExe = path.resolve(exePath);
  const scriptArgs = Array.isArray(args) ? args : [];
  const cmdLine = [`"${resolvedExe}"`, ...scriptArgs.map((a) => `"${String(a).replace(/"/g, '\\"')}"`)].join(' ');
  const cwd = spawnOptions.cwd ? path.resolve(spawnOptions.cwd) : path.dirname(resolvedExe);
  const faultStage = typeof spawnOptions._testFaultStage === 'string' ? spawnOptions._testFaultStage : '';

  const pipeShortName = `gov-probe-anchor-${process.pid}-${crypto.randomUUID()}`;
  const pipePath = `\\\\.\\pipe\\${pipeShortName}`;
  const authToken = crypto.randomBytes(32).toString('hex');

  // Pipe name, authToken, and commitTimeoutMs are passed strictly via private stdin pipe, never CLI/env/logs.
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    '$cfgLine = [Console]::In.ReadLine()',
    'if ([string]::IsNullOrEmpty($cfgLine)) { [Console]::Error.WriteLine("ANCHOR_CLEANUP|NO_TARGET|0|Missing stdin config"); exit 120 }',
    '$cfg = $cfgLine | ConvertFrom-Json',
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Diagnostics;',
    'using System.IO;',
    'using System.IO.Pipes;',
    'using System.Runtime.InteropServices;',
    'using System.Text;',
    'using System.Threading;',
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
    '  private static string ReadPipeLine(NamedPipeClientStream pipe, int timeoutMs) {',
    '    var sb = new StringBuilder();',
    '    var buf = new byte[1];',
    '    var sw = Stopwatch.StartNew();',
    '    while (sw.ElapsedMilliseconds < timeoutMs) {',
    '      int remaining = Math.Max(1, timeoutMs - (int)sw.ElapsedMilliseconds);',
    '      var task = pipe.ReadAsync(buf, 0, 1);',
    '      if (!task.Wait(remaining)) return null;',
    '      int n = task.Result;',
    '      if (n <= 0) return null;',
    '      char c = (char)buf[0];',
    '      if (c == \'\\n\') return sb.ToString().Trim();',
    '      if (c != \'\\r\') sb.Append(c);',
    '      if (sb.Length > 512) return null;',
    '    }',
    '    return null;',
    '  }',
    '  private static void CleanupTarget(IntPtr hProcess, int pid, bool resumed, string reason, bool simulateWaitTimeout = false) {',
    '    string prefix = resumed ? "Post-resume: " : "Pre-resume: ";',
    '    if (hProcess == IntPtr.Zero) {',
    '      Console.Error.WriteLine("ANCHOR_CLEANUP|NO_TARGET|0|" + prefix + reason);',
    '      return;',
    '    }',
    '    if (simulateWaitTimeout) {',
    '      uint sw = WaitForSingleObject(hProcess, 50);',
    '      Console.Error.WriteLine("ANCHOR_CLEANUP|TARGET_CLEANUP_FAILED|" + pid + "|TermOk=False;WaitResult=" + sw + ";" + prefix + reason);',
    '      return;',
    '    }',
    '    bool termOk = false;',
    '    try { termOk = TerminateProcess(hProcess, 1); } catch {}',
    '    uint w = WaitForSingleObject(hProcess, 3500);',
    '    if (w == 0) {',
    '      Console.Error.WriteLine("ANCHOR_CLEANUP|TARGET_TERMINATED|" + pid + "|" + prefix + reason);',
    '    } else {',
    '      Console.Error.WriteLine("ANCHOR_CLEANUP|TARGET_CLEANUP_FAILED|" + pid + "|TermOk=" + termOk + ";WaitResult=" + w + ";" + prefix + reason);',
    '    }',
    '  }',
    '  public static int Run(string pipeName, string authToken, string exe, string cmdLine, string cwd, string faultStage, int commitTimeoutMs) {',
    '    if (faultStage == "FAIL_BEFORE_CREATE_PROCESS") {',
    '      Console.Error.WriteLine("ANCHOR_CLEANUP|NO_TARGET|0|Pre-resume: Injected failure before CreateProcessW");',
    '      return 128;',
    '    }',
    '    if (faultStage == "UNEXPECTED_EXIT_WITHOUT_ACK") {',
    '      return 199;',
    '    }',
    '    var si = new STARTUPINFO();',
    '    si.cb = Marshal.SizeOf(typeof(STARTUPINFO));',
    '    si.dwFlags = 0x00000100;',
    '    si.hStdInput = GetStdHandle(-10);',
    '    si.hStdOutput = GetStdHandle(-11);',
    '    si.hStdError = GetStdHandle(-12);',
    '    PROCESS_INFORMATION pi;',
    '    var sbCmd = new StringBuilder(cmdLine);',
    '    if (!CreateProcessW(exe, sbCmd, IntPtr.Zero, IntPtr.Zero, true, 0x00000004u | 0x08000000u, IntPtr.Zero, cwd, ref si, out pi)) {',
    '      Console.Error.WriteLine("ANCHOR_CLEANUP|NO_TARGET|0|Pre-resume: CreateProcessW failed: " + Marshal.GetLastWin32Error());',
    '      return 127;',
    '    }',
    '    bool resumed = false;',
    '    bool handedOff = false;',
    '    int pid = 0;',
    '    try {',
    '      pid = GetProcessId(pi.hProcess);',
    '      if (faultStage == "FAIL_AFTER_CREATE_PROCESS_BEFORE_CONNECT") {',
    '        CleanupTarget(pi.hProcess, pid, false, "Injected failure after CreateProcessW");',
    '        return 126;',
    '      }',
    '      if (!string.IsNullOrEmpty(faultStage) && faultStage.StartsWith("DELAY_BEFORE_CONNECT_MS:")) {',
    '        int delayMs = 0;',
    '        int.TryParse(faultStage.Substring("DELAY_BEFORE_CONNECT_MS:".Length), out delayMs);',
    '        if (delayMs > 0) Thread.Sleep(delayMs);',
    '      }',
    '      long ct, et, kt, ut;',
    '      if (pid <= 0 || !GetProcessTimes(pi.hProcess, out ct, out et, out kt, out ut)) {',
    '        CleanupTarget(pi.hProcess, pid, false, "GetProcessTimes failed: " + Marshal.GetLastWin32Error());',
    '        return 126;',
    '      }',
    '      string ctIso = DateTime.FromFileTimeUtc(ct).ToString("o");',
    '      int helperPid = Process.GetCurrentProcess().Id;',
    '      using (var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous)) {',
    '        client.Connect(800);',
    '        if (faultStage == "FAIL_AFTER_CONNECT_BEFORE_ANCHOR") {',
    '          CleanupTarget(pi.hProcess, pid, false, "Injected failure before anchor write");',
    '          return 125;',
    '        }',
    '        byte[] msg = Encoding.UTF8.GetBytes("ANCHOR|" + helperPid + "|" + authToken + "|" + pid + "|" + ctIso + "\\n");',
    '        client.Write(msg, 0, msg.Length);',
    '        client.Flush();',
    '        string cmd = ReadPipeLine(client, 3000);',
    '        if (cmd != ("RESUME|" + pid)) {',
    '          CleanupTarget(pi.hProcess, pid, false, "Host aborted or unexpected resume cmd: " + (cmd ?? "EOF"));',
    '          return 124;',
    '        }',
    '        if (faultStage == "FAIL_RESUME_THREAD" || ResumeThread(pi.hThread) == 0xFFFFFFFFu) {',
    '          CleanupTarget(pi.hProcess, pid, false, "ResumeThread failed");',
    '          byte[] failMsg = Encoding.UTF8.GetBytes("RESUME_FAILED|" + pid + "\\n");',
    '          try { client.Write(failMsg, 0, failMsg.Length); client.Flush(); } catch {}',
    '          return 125;',
    '        }',
    '        resumed = true;',
    '        if (!string.IsNullOrEmpty(faultStage) && faultStage.StartsWith("DELAY_AFTER_RESUME_MS:")) {',
    '          int delayMs = 0;',
    '          int.TryParse(faultStage.Substring("DELAY_AFTER_RESUME_MS:".Length), out delayMs);',
    '          if (delayMs > 0) Thread.Sleep(delayMs);',
    '        }',
    '        if (faultStage == "DISCONNECT_AFTER_RESUME") {',
    '          CleanupTarget(pi.hProcess, pid, true, "Pipe disconnected after ResumeThread");',
    '          return 122;',
    '        }',
    '        if (faultStage == "SIMULATE_TARGET_CLEANUP_TIMEOUT") {',
    '          CleanupTarget(pi.hProcess, pid, true, "Simulated cleanup wait timeout", true);',
    '          return 121;',
    '        }',
    '        string resumedPayload = "RESUMED|" + pid + "\\n";',
    '        if (faultStage == "SEND_PREMATURE_COMMITTED") {',
    '          resumedPayload = "OWNERSHIP_COMMITTED|" + pid + "\\n";',
    '        } else if (faultStage == "SEND_WRONG_PID_RESUMED") {',
    '          resumedPayload = "RESUMED|" + (pid + 99999) + "\\n";',
    '        } else if (faultStage == "SEND_MALFORMED_RESUMED") {',
    '          resumedPayload = "RESUMED|" + pid + "|EXTRA\\n";',
    '        }',
    '        byte[] okMsg = Encoding.UTF8.GetBytes(resumedPayload);',
    '        client.Write(okMsg, 0, okMsg.Length);',
    '        client.Flush();',
    '        string commitCmd = ReadPipeLine(client, commitTimeoutMs);',
    '        if (commitCmd != ("COMMIT_OWNERSHIP|" + pid + "|" + authToken)) {',
    '          CleanupTarget(pi.hProcess, pid, true, "Ownership commit rejected or timed out: " + (commitCmd ?? "EOF"));',
    '          return 122;',
    '        }',
    '        if (faultStage == "DROP_COMMITTED_ACK") {',
    '          handedOff = true;',
    '        } else if (faultStage == "SEND_WRONG_COMMITTED_ACK") {',
    '          byte[] wrongMsg = Encoding.UTF8.GetBytes("OWNERSHIP_COMMITTED|" + (pid + 99999) + "\\n");',
    '          client.Write(wrongMsg, 0, wrongMsg.Length);',
    '          client.Flush();',
    '          handedOff = true;',
    '        } else {',
    '          byte[] committedMsg = Encoding.UTF8.GetBytes("OWNERSHIP_COMMITTED|" + pid + "\\n");',
    '          client.Write(committedMsg, 0, committedMsg.Length);',
    '          if (faultStage == "SEND_DUPLICATE_COMMITTED") {',
    '            client.Write(committedMsg, 0, committedMsg.Length);',
    '          }',
    '          client.Flush();',
    '          handedOff = true;',
    '        }',
    '      }',
    '      CloseHandle(pi.hThread); pi.hThread = IntPtr.Zero;',
    '      WaitForSingleObject(pi.hProcess, 0xFFFFFFFFu);',
    '      int code = 0;',
    '      GetExitCodeProcess(pi.hProcess, out code);',
    '      return code;',
    '    } catch (Exception ex) {',
    '      if (!handedOff) {',
    '        CleanupTarget(pi.hProcess, pid, resumed, ex.Message);',
    '      }',
    '      return 123;',
    '    } finally {',
    '      if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);',
    '      if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);',
    '    }',
    '  }',
    '}',
    '"@',
    '$ec = [GovSpawnAnchor]::Run([string]$cfg.pipeName, [string]$cfg.authToken, [string]$cfg.exe, [string]$cfg.cmd, [string]$cfg.cwd, [string]$cfg.faultStage, [int]$cfg.commitTimeoutMs)',
    'exit $ec',
  ].join('\n');

  return new Promise((resolve) => {
    let settled = false;
    let cleanupDone = false;
    let state = 'AWAITING_ANCHOR';
    let commitSent = false;
    let acceptedData = null;
    let cancelling = false;
    let wrapper = null;
    let wrapperExited = false;
    let wrapperExitCode = null;
    let pipeServer = null;
    let activeHelperSocket = null;
    let anchorErr = '';
    const rejectedAttempts = [];

    const closePipeServer = () => {
      if (pipeServer) {
        try { pipeServer.close(); } catch {}
        pipeServer = null;
      }
    };

    const parseHelperCleanup = () => {
      const lines = anchorErr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (lines[i].startsWith('ANCHOR_CLEANUP|')) {
          const parts = lines[i].split('|');
          const status = parts[1] || 'UNVERIFIED';
          const pidNum = Number.parseInt(parts[2] || '0', 10);
          const detail = parts.slice(3).join('|');
          return {
            found: true,
            status,
            pid: Number.isInteger(pidNum) && pidNum > 0 ? pidNum : null,
            detail,
          };
        }
      }
      return { found: false, status: 'UNVERIFIED', pid: null, detail: anchorErr.trim() };
    };

    const finishSuccess = (data) => {
      if (settled) return;
      settled = true;
      state = 'COMMITTED';
      clearTimeout(timer);
      closePipeServer();
      resolve({
        ok: true,
        child: wrapper,
        pid: data.pid,
        initialCreationDate: data.initialCreationDate,
        spawnedAtMs: Date.now(),
        rejectedAttempts: rejectedAttempts.slice(),
      });
    };

    const abortAndWaitForCleanup = async (reason, code = 'SPAWN_ANCHOR_FAILED') => {
      if (settled) return;
      const previousState = state;
      settled = true;
      state = 'ABORTING';
      cancelling = true;
      clearTimeout(timer);

      if (activeHelperSocket && !activeHelperSocket.destroyed) {
        try {
          activeHelperSocket.write('ABORT\n');
          activeHelperSocket.end();
        } catch {}
      }
      closePipeServer();

      const canRecoverOwnership =
        previousState === 'AWAITING_COMMIT_ACK' &&
        commitSent &&
        Boolean(acceptedData && acceptedData.pid && acceptedData.initialCreationDate);

      if (wrapper && !wrapperExited && wrapper.exitCode === null && wrapper.signalCode === null) {
        if (previousState === 'AWAITING_ANCHOR') {
          try {
            if (wrapper.stdin && !wrapper.stdin.destroyed) wrapper.stdin.end();
          } catch {}
        }
        const initialWaitMs = canRecoverOwnership ? Math.min(cleanupTimeoutMs, 600) : cleanupTimeoutMs;
        await waitForNaturalExit(wrapper, initialWaitMs);
      }

      let helperStillAlive = Boolean(wrapper && wrapper.exitCode === null && wrapper.signalCode === null);
      let parsed = parseHelperCleanup();
      const targetPidMatches = parsed.pid && acceptedData ? parsed.pid === acceptedData.pid : Boolean(parsed.pid);
      const helperConfirmedCleanup = !helperStillAlive &&
        parsed.found &&
        (parsed.status === 'NO_TARGET' || (parsed.status === 'TARGET_TERMINATED' && targetPidMatches));

      if (!helperConfirmedCleanup && canRecoverOwnership) {
        let resolvedOwnerSid = typeof spawnOptions.expectedOwnerSid === 'string'
          ? spawnOptions.expectedOwnerSid
          : null;
        if (resolvedOwnerSid === null && spawnOptions.expectedOwnerSid === undefined) {
          try {
            const sid = await winInspect.getCurrentUserSid();
            resolvedOwnerSid = typeof sid === 'string' && sid.trim() ? sid.trim() : null;
          } catch {
            resolvedOwnerSid = null;
          }
        }
        const recoveryIdentityRecord = {
          pid: acceptedData.pid,
          expectedExecutablePath: resolvedExe,
          expectedScriptPath: scriptArgs[0] ? path.resolve(String(scriptArgs[0])) : '',
          expectedOwnerSid: resolvedOwnerSid || null,
          spawnedAtMs: acceptedData.spawnedAtMs,
          initialCreationDate: acceptedData.initialCreationDate,
        };
        const recoveryRes = await cleanupProbeChild(
          { exitCode: null, signalCode: null, stdout: null, stderr: null },
          recoveryIdentityRecord,
          {
            openProcessHandleFn: typeof spawnOptions.openProcessHandleFn === 'function'
              ? spawnOptions.openProcessHandleFn
              : null,
            cleanupTimeoutMs,
          }
        );

        if (recoveryRes && recoveryRes.ok === true && wrapper && !wrapperExited && wrapper.exitCode === null && wrapper.signalCode === null) {
          await waitForNaturalExit(wrapper, Math.min(cleanupTimeoutMs, 2000));
        }
        await drainChildStreams(wrapper, 150);
        cleanupDone = true;
        helperStillAlive = Boolean(wrapper && wrapper.exitCode === null && wrapper.signalCode === null);

        if (recoveryRes && recoveryRes.ok === true && !helperStillAlive) {
          const recStatus = recoveryRes.status === 'NOT_FOUND'
            ? 'RECOVERED_TARGET_NOT_FOUND'
            : 'RECOVERED_HANDLE_TERMINATED';
          resolve({
            ok: false,
            code,
            error: redactString(reason || 'Failed to capture spawn-bound Win32 process anchor.'),
            cleanup: {
              ok: true,
              status: recStatus,
              recoveryUsed: true,
              targetPid: acceptedData.pid,
              helperExited: true,
              helperExitCode: wrapper ? (wrapper.exitCode ?? wrapperExitCode) : null,
              detail: redactString('Recovered ownership via handle-bound verified cleanup.'),
            },
            rejectedAttempts: rejectedAttempts.slice(),
          });
          return;
        }

        const failStatus = (recoveryRes && recoveryRes.ok)
          ? 'HELPER_CLEANUP_TIMEOUT'
          : ((recoveryRes && recoveryRes.status) || 'RECOVERY_CLEANUP_FAILED');
        const failCode = (recoveryRes && recoveryRes.ok)
          ? 'HELPER_CLEANUP_TIMEOUT'
          : ((recoveryRes && recoveryRes.code) || 'RECOVERY_CLEANUP_FAILED');
        resolve({
          ok: false,
          code: 'SPAWN_ANCHOR_CLEANUP_UNVERIFIED',
          error: redactString(reason || 'Failed to capture spawn-bound Win32 process anchor.'),
          cleanup: {
            ok: false,
            status: failStatus,
            code: failCode,
            recoveryUsed: true,
            targetPid: acceptedData.pid,
            helperExited: !helperStillAlive,
            helperExitCode: wrapper ? (wrapper.exitCode ?? wrapperExitCode) : null,
            detail: redactString((recoveryRes && recoveryRes.error) || 'Ownership recovery cleanup failed or could not be verified.'),
          },
          rejectedAttempts: rejectedAttempts.slice(),
        });
        return;
      }

      await drainChildStreams(wrapper, 150);
      cleanupDone = true;
      helperStillAlive = Boolean(wrapper && wrapper.exitCode === null && wrapper.signalCode === null);
      parsed = parseHelperCleanup();
      const targetCleanupVerified = !helperStillAlive &&
        parsed.found &&
        (parsed.status === 'NO_TARGET' || (parsed.status === 'TARGET_TERMINATED' && (parsed.pid && acceptedData ? parsed.pid === acceptedData.pid : Boolean(parsed.pid))));

      resolve({
        ok: false,
        code: targetCleanupVerified ? code : 'SPAWN_ANCHOR_CLEANUP_UNVERIFIED',
        error: redactString(reason || 'Failed to capture spawn-bound Win32 process anchor.'),
        cleanup: {
          ok: targetCleanupVerified,
          status: targetCleanupVerified ? parsed.status : (helperStillAlive ? 'HELPER_CLEANUP_TIMEOUT' : parsed.status),
          targetPid: parsed.pid || (acceptedData && acceptedData.pid) || null,
          helperExited: !helperStillAlive,
          helperExitCode: wrapper ? (wrapper.exitCode ?? wrapperExitCode) : null,
          detail: redactString(parsed.detail || ''),
        },
        rejectedAttempts: rejectedAttempts.slice(),
      });
    };

    const timer = setTimeout(() => {
      abortAndWaitForCleanup(`Win32 spawn-bound anchor timed out after ${anchorTimeoutMs} ms.`, 'SPAWN_ANCHOR_TIMEOUT');
    }, anchorTimeoutMs);

    pipeServer = net.createServer((socket) => {
      let buf = '';
      let clientAuthenticated = false;

      socket.on('data', (chunk) => {
        if (buf.length + chunk.length > 2048) {
          rejectedAttempts.push('OVERSIZED_PIPE_PAYLOAD');
          try { socket.destroy(); } catch {}
          return;
        }
        buf += chunk.toString('utf8');
        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;

          if (!clientAuthenticated) {
            if (cancelling || settled || state !== 'AWAITING_ANCHOR') {
              rejectedAttempts.push('DUPLICATE_OR_LATE_ANCHOR');
              try {
                socket.write('ABORT\n');
                socket.destroy();
              } catch {}
              return;
            }
            const parts = line.split('|');
            const msgType = parts[0];
            const helperPidRaw = parts[1] || '';
            const recvToken = parts[2] || '';
            const targetPidRaw = parts[3] || '';
            const parsedCt = parts[4] || '';
            const helperPid = /^\d+$/.test(helperPidRaw) ? Number(helperPidRaw) : -1;
            const targetPid = /^\d+$/.test(targetPidRaw) ? Number(targetPidRaw) : -1;
            const tokenMatches = typeof recvToken === 'string' &&
              recvToken.length === authToken.length &&
              crypto.timingSafeEqual(Buffer.from(recvToken, 'utf8'), Buffer.from(authToken, 'utf8'));
            const helperPidMatches = Boolean(wrapper && Number.isInteger(wrapper.pid) && helperPid === wrapper.pid);

            if (
              msgType !== 'ANCHOR' ||
              parts.length !== 5 ||
              !helperPidMatches ||
              !tokenMatches ||
              !Number.isInteger(targetPid) ||
              targetPid <= 0 ||
              !parsedCt ||
              Number.isNaN(Date.parse(parsedCt))
            ) {
              // Reject rogue/malformed client without tearing down the server or cancelling the legitimate helper.
              rejectedAttempts.push(helperPidMatches && tokenMatches ? 'MALFORMED_ANCHOR' : 'UNAUTHENTICATED_CLIENT');
              try { socket.destroy(); } catch {}
              return;
            }

            clientAuthenticated = true;
            state = 'AWAITING_RESUMED';
            acceptedData = { pid: targetPid, initialCreationDate: parsedCt, spawnedAtMs: Date.now() };
            activeHelperSocket = socket;
            try {
              socket.write(`RESUME|${targetPid}\n`);
            } catch (writeErr) {
              abortAndWaitForCleanup(writeErr.message || 'Failed to send RESUME to helper.');
            }
            return;
          }

          if (socket !== activeHelperSocket) {
            rejectedAttempts.push('UNEXPECTED_CONTROL_SOCKET');
            try { socket.destroy(); } catch {}
            return;
          }

          if (state === 'COMMITTED') {
            rejectedAttempts.push('DUPLICATE_COMMIT_ACK');
            try { socket.destroy(); } catch {}
            return;
          }

          if (state === 'ABORTING' || cancelling || settled) {
            try { socket.destroy(); } catch {}
            return;
          }

          if (state === 'AWAITING_RESUMED') {
            if (parseExactPidMessage(line, 'RESUMED', acceptedData.pid)) {
              if (spawnOptions._testAbortOnResumed) {
                abortAndWaitForCleanup('Aborted while helper awaited final ownership commit.', 'SPAWN_COMMIT_ABORTED');
                return;
              }
              state = 'AWAITING_COMMIT_ACK';
              if (spawnOptions._testDropCommitAck) {
                return;
              }
              try {
                commitSent = true;
                socket.write(`COMMIT_OWNERSHIP|${acceptedData.pid}|${authToken}\n`);
                if (spawnOptions._testSendDuplicateCommit) {
                  socket.write(`COMMIT_OWNERSHIP|${acceptedData.pid}|${authToken}\n`);
                }
              } catch (writeErr) {
                abortAndWaitForCleanup(writeErr.message || 'Failed to send COMMIT_OWNERSHIP to helper.');
              }
              return;
            }
            if (parseExactPidMessage(line, 'RESUME_FAILED', acceptedData.pid)) {
              try { socket.destroy(); } catch {}
              abortAndWaitForCleanup('Win32 helper ResumeThread failed and cleaned up target.', 'SPAWN_RESUME_FAILED');
              return;
            }
            if (line.startsWith('OWNERSHIP_COMMITTED|')) {
              rejectedAttempts.push('OUT_OF_ORDER_CONTROL_MESSAGE');
              abortAndWaitForCleanup('Received out-of-order OWNERSHIP_COMMITTED before RESUMED.', 'SPAWN_CONTROL_OUT_OF_ORDER');
              return;
            }
            rejectedAttempts.push(line.startsWith('RESUMED|') ? 'WRONG_OR_MALFORMED_RESUMED' : 'UNEXPECTED_CONTROL_MESSAGE');
            abortAndWaitForCleanup('Rejected malformed or wrong-PID control message while awaiting RESUMED.', 'SPAWN_RESUMED_INVALID');
            return;
          }

          if (state === 'AWAITING_COMMIT_ACK') {
            if (parseExactPidMessage(line, 'OWNERSHIP_COMMITTED', acceptedData.pid)) {
              finishSuccess(acceptedData);
              try { socket.destroy(); } catch {}
              return;
            }
            rejectedAttempts.push('UNEXPECTED_CONTROL_MESSAGE');
            abortAndWaitForCleanup('Invalid or unexpected control message while awaiting OWNERSHIP_COMMITTED.', 'SPAWN_COMMIT_INVALID');
            return;
          }
        }
      });
      socket.on('close', () => {
        if (socket === activeHelperSocket && (state === 'AWAITING_RESUMED' || state === 'AWAITING_COMMIT_ACK')) {
          abortAndWaitForCleanup('Authenticated helper pipe closed unexpectedly before ownership commit.', 'SPAWN_PIPE_DISCONNECTED');
        }
      });
      socket.on('error', () => {
        if (socket === activeHelperSocket && (state === 'AWAITING_RESUMED' || state === 'AWAITING_COMMIT_ACK')) {
          abortAndWaitForCleanup('Authenticated helper pipe errored before ownership commit.', 'SPAWN_PIPE_DISCONNECTED');
        }
      });
    });

    pipeServer.on('error', (err) => {
      abortAndWaitForCleanup(err.message || 'Anchor Named Pipe error.');
    });

    pipeServer.listen(pipePath, () => {
      if (typeof spawnOptions._onPipeListening === 'function') {
        try {
          spawnOptions._onPipeListening({ pipePath, authToken });
        } catch {}
      }
      try {
        wrapper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
          cwd,
          env: spawnOptions.env,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (spawnErr) {
        abortAndWaitForCleanup(spawnErr.message || 'Failed to launch Win32 anchor wrapper.');
        return;
      }

      if (wrapper.stderr) {
        wrapper.stderr.on('data', (d) => {
          if (!cleanupDone && anchorErr.length < 2048) {
            anchorErr += d.toString('utf8');
          }
        });
      }
      wrapper.on('error', (err) => {
        abortAndWaitForCleanup(err.message || 'Win32 anchor wrapper process error.');
      });
      wrapper.on('exit', (code) => {
        wrapperExited = true;
        wrapperExitCode = code;
        if (!settled && !cancelling) {
          abortAndWaitForCleanup(anchorErr.trim() || `Win32 anchor wrapper exited with code ${code} before delivering spawn anchor.`);
        }
      });

      try {
        const cfgPayload = JSON.stringify({
          pipeName: pipeShortName,
          authToken,
          exe: resolvedExe,
          cmd: cmdLine,
          cwd,
          faultStage,
          commitTimeoutMs,
        });
        wrapper.stdin.write(`${cfgPayload}\n`);
      } catch (stdinErr) {
        abortAndWaitForCleanup(stdinErr.message || 'Failed to write config to Win32 anchor wrapper.');
      }
    });
  });
}

function createBridgeProbes(options = {}) {
  const brokerPort = Number.isInteger(options.brokerPort)
    ? options.brokerPort
    : Number(process.env.BROKER_PORT || 5761);
  const rawCredDir = (options.credentialDir || process.env.BROKER_CREDENTIAL_DIR || '').trim();
  const credentialDir = rawCredDir
    ? path.resolve(rawCredDir)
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
      expectedOwnerSid: expectedOwnerSid || null,
      openProcessHandleFn,
      cleanupTimeoutMs,
    });
    if (!spawnRes || !spawnRes.ok || !spawnRes.child) {
      return {
        ok: false,
        state: 'ERROR',
        code: (spawnRes && spawnRes.code) || 'SPAWN_ANCHOR_FAILED',
        error: redactString((spawnRes && spawnRes.error) || 'Failed to capture spawn-bound MCP process anchor.'),
        cleanup: (spawnRes && spawnRes.cleanup) ? spawnRes.cleanup : {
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
      expectedOwnerSid: expectedOwnerSid || null,
      openProcessHandleFn,
      cleanupTimeoutMs,
    });
    if (!spawnRes || !spawnRes.ok || !spawnRes.child) {
      return {
        ok: false,
        state: 'ERROR',
        code: (spawnRes && spawnRes.code) || 'SPAWN_ANCHOR_FAILED',
        error: redactString((spawnRes && spawnRes.error) || 'Failed to capture spawn-bound Host process anchor.'),
        cleanup: (spawnRes && spawnRes.cleanup) ? spawnRes.cleanup : {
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
              if (msg.error && msg.error.code === 'EXTENSION_DISABLED') {
                clearTimeout(timer);
                finish(resolve, {
                  ok: false,
                  state: 'DISABLED_BY_OWNER',
                  code: 'EXTENSION_DISABLED',
                  error: redactString(msg.error.message || 'Browser Extension integration is disabled by Owner policy.'),
                  details: {
                    op: 'health',
                    brokerOk: true,
                    browserExtensionEnabled: false,
                  },
                });
                try { child.stdin.end(); } catch {}
                return;
              }
              if (msg.error && msg.error.code === 'PET_DISABLED') {
                clearTimeout(timer);
                finish(resolve, {
                  ok: false,
                  state: 'DISABLED_BY_OWNER',
                  code: 'PET_DISABLED',
                  error: redactString(msg.error.message || 'PET access is disabled by Owner policy.'),
                  details: {
                    op: 'health',
                    brokerOk: true,
                    petEnabled: false,
                  },
                });
                try { child.stdin.end(); } catch {}
                return;
              }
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
                ...(typeof msg.data.petEnabled === 'boolean' ? { petEnabled: msg.data.petEnabled } : {}),
                ...(typeof msg.data.browserExtensionEnabled === 'boolean'
                  ? { browserExtensionEnabled: msg.data.browserExtensionEnabled }
                  : {}),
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

    if (nm.status !== winInspect.EDGE_NM_VALID_STATUS) {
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

    const cred = typeof options.loadExtensionTokenFn === 'function'
      ? await options.loadExtensionTokenFn()
      : await loadValidatedRoleToken('extension');
    if (!cred || !cred.ok) {
      return {
        ok: false,
        state: 'ERROR',
        code: (cred && cred.code) || 'CREDENTIAL_ERROR',
        error: redactString((cred && cred.error) || 'Extension DPAPI credential unavailable.'),
        details: null,
      };
    }

    if (typeof options.runHostProbeFn === 'function') {
      return options.runHostProbeFn({ brokerPort, extensionToken: cred.token, brokerStatus, nm });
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
