'use strict';

const net = require('node:net');
const path = require('node:path');
const readline = require('node:readline');
const { execFileSync } = require('node:child_process');

const {
  createRuntimeSupervisor,
  createWindowsJobProcessLauncher,
} = require('./runtime-supervisor');

function createSidecarRunner({
  pythonPath,
  sidecarScriptPath = path.join(__dirname, 'governance_hermes_sidecar.py'),
  hermesSrc,
  hermesHome,
  baseUrl,
  model = 'qwen3-1.7b',
  nodeExe = process.execPath,
  bridgeScriptPath = path.join(__dirname, 'mock-core-bridge.js'),
  projectRoot = process.cwd(),
  allowedRoots = [process.cwd()],
  auditLogPath = '',
  admissionController,
  supervisor = null,
} = {}) {
  if (!pythonPath) throw new Error('pythonPath is required');
  if (!hermesSrc) throw new Error('hermesSrc is required');
  if (!hermesHome) throw new Error('hermesHome is required');
  if (!baseUrl) throw new Error('baseUrl is required');
  if (!admissionController) throw new Error('admissionController is required');

  const rtSupervisor = supervisor || createRuntimeSupervisor({
    admissionController,
  });

  let rpcServer = null;
  let rpcSocket = null;
  let rpcRl = null;
  let seq = 0;
  const pending = new Map();

  function closeRpc() {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('SIDECAR_RPC_CLOSED'));
    }
    pending.clear();
    if (rpcRl) {
      try { rpcRl.close(); } catch { /* ignore */ }
      rpcRl = null;
    }
    if (rpcSocket) {
      try { rpcSocket.destroy(); } catch { /* ignore */ }
      rpcSocket = null;
    }
    if (rpcServer) {
      try {
        if (typeof rpcServer.closeAllConnections === 'function') rpcServer.closeAllConnections();
        rpcServer.close();
        rpcServer.unref();
      } catch { /* ignore */ }
      rpcServer = null;
    }
  }

  function callRpc(method, params = {}, timeoutMs = 20000) {
    if (!rpcSocket || rpcSocket.destroyed) {
      return Promise.reject(new Error('SIDECAR_RPC_NOT_CONNECTED'));
    }
    seq += 1;
    const id = seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`SIDECAR_RPC_TIMEOUT:${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      rpcSocket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  async function start({
    profile = 'GPU_Q4',
    timeoutMs = 30000,
    signal = null,
  } = {}) {
    if (rtSupervisor.getOwnedChild()) {
      throw new Error('Owned runtime child is already active');
    }
    let connected = false;
    rpcServer = net.createServer((socket) => {
      if (rpcSocket) {
        socket.destroy();
        return;
      }
      rpcSocket = socket;
      connected = true;
      socket.on('error', () => {});
      rpcRl = readline.createInterface({ input: socket, crlfDelay: Infinity });
      rpcRl.on('error', () => {});
      rpcRl.on('line', (line) => {
        if (!line || !line.trim()) return;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        const entry = pending.get(msg.id);
        if (entry) {
          pending.delete(msg.id);
          clearTimeout(entry.timer);
          entry.resolve(msg);
        }
      });
    });

    await new Promise((resolve, reject) => {
      rpcServer.once('error', reject);
      rpcServer.listen(0, '127.0.0.1', resolve);
    });
    const { port } = rpcServer.address();

    const args = [
      sidecarScriptPath,
      '--hermes-src', hermesSrc,
      '--hermes-home', hermesHome,
      '--base-url', baseUrl,
      '--model', model,
      '--node-exe', nodeExe,
      '--bridge-script', bridgeScriptPath,
      '--project-root', projectRoot,
      '--allowed-roots', Array.isArray(allowedRoots) ? allowedRoots.join(';') : String(allowedRoots),
      '--rpc-port', String(port),
    ];
    if (auditLogPath) {
      args.push('--audit-log', auditLogPath);
    }

    let pingResult = null;
    const res = await rtSupervisor.start({
      profile,
      command: pythonPath,
      args,
      timeoutMs,
      signal,
      readyProbeFn: async () => {
        if (!connected) return false;
        const pong = await callRpc('ping', {}, 5000);
        if (pong && pong.ok && pong.result && pong.result.status === 'READY') {
          pingResult = pong.result;
          return true;
        }
        return false;
      },
    });

    if (!res.ok) {
      closeRpc();
      return res;
    }

    return {
      ...res,
      sidecarReady: pingResult,
    };
  }

  async function stop(reason = 'requested_stop') {
    const t0 = Date.now();
    try {
      const cleanup = await rtSupervisor.stop(reason);
      return {
        ...cleanup,
        totalStopMs: Date.now() - t0,
      };
    } finally {
      closeRpc();
    }
  }

  return {
    start,
    stop,
    callRpc,
    beforeWorkUnit: (opts) => rtSupervisor.beforeWorkUnit(opts),
    getState: () => rtSupervisor.getState(),
    getOwnedChild: () => rtSupervisor.getOwnedChild(),
    getAuditLog: () => rtSupervisor.getAuditLog(),
  };
}

const OS_ISOLATION_PROBE_CS = `
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class GovIsolationProbe {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct STARTUPINFOW {
    public uint cb;
    public string lpReserved;
    public string lpDesktop;
    public string lpTitle;
    public uint dwX;
    public uint dwY;
    public uint dwXSize;
    public uint dwYSize;
    public uint dwXCountChars;
    public uint dwYCountChars;
    public uint dwFillAttribute;
    public uint dwFlags;
    public short wShowWindow;
    public short cbReserved2;
    public IntPtr lpReserved2;
    public IntPtr hStdInput;
    public IntPtr hStdOutput;
    public IntPtr hStdError;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION {
    public IntPtr hProcess;
    public IntPtr hThread;
    public uint dwProcessId;
    public uint dwThreadId;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct SID_AND_ATTRIBUTES {
    public IntPtr Sid;
    public uint Attributes;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct TOKEN_MANDATORY_LABEL {
    public SID_AND_ATTRIBUTES Label;
  }

  [DllImport("kernel32.dll")]
  public static extern IntPtr GetCurrentProcess();

  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);

  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern bool CreateRestrictedToken(IntPtr ExistingTokenHandle, uint Flags, uint DisableSidCount, IntPtr SidsToDisable, uint DeletePrivilegeCount, IntPtr PrivilegesToDelete, uint RestrictedSidCount, IntPtr SidsToRestrict, out IntPtr NewTokenHandle);

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool ConvertStringSidToSidW(string StringSid, out IntPtr Sid);

  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern bool SetTokenInformation(IntPtr TokenHandle, int TokenInformationClass, ref TOKEN_MANDATORY_LABEL TokenInformation, uint TokenInformationLength);

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CreateProcessAsUserW(IntPtr hToken, string lpApplicationName, StringBuilder lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFOW lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr hObject);

  [DllImport("kernel32.dll")]
  public static extern IntPtr LocalFree(IntPtr hMem);

  public static string ProbeLowIntegrity(string cmdLine) {
    IntPtr hToken = IntPtr.Zero;
    IntPtr hRestricted = IntPtr.Zero;
    IntPtr pLowSid = IntPtr.Zero;
    try {
      if (!OpenProcessToken(GetCurrentProcess(), 0x0002 | 0x0008 | 0x0001 | 0x0080, out hToken)) {
        return "ERROR|OpenProcessToken|" + Marshal.GetLastWin32Error();
      }
      if (!CreateRestrictedToken(hToken, 0x1, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, out hRestricted)) {
        return "ERROR|CreateRestrictedToken|" + Marshal.GetLastWin32Error();
      }
      if (!ConvertStringSidToSidW("S-1-16-4096", out pLowSid)) {
        return "ERROR|ConvertStringSidToSidW|" + Marshal.GetLastWin32Error();
      }
      var tml = new TOKEN_MANDATORY_LABEL();
      tml.Label.Sid = pLowSid;
      tml.Label.Attributes = 0x00000020; // SE_GROUP_INTEGRITY
      if (!SetTokenInformation(hRestricted, 25, ref tml, (uint)Marshal.SizeOf(tml))) {
        return "ERROR|SetTokenInformation|" + Marshal.GetLastWin32Error();
      }
      var si = new STARTUPINFOW();
      si.cb = (uint)Marshal.SizeOf(typeof(STARTUPINFOW));
      var pi = new PROCESS_INFORMATION();
      var sb = new StringBuilder(cmdLine);
      if (!CreateProcessAsUserW(hRestricted, null, sb, IntPtr.Zero, IntPtr.Zero, false, 0x08000000, IntPtr.Zero, null, ref si, out pi)) {
        return "ERROR|CreateProcessAsUserW|" + Marshal.GetLastWin32Error();
      }
      WaitForSingleObject(pi.hProcess, 5000);
      uint ex = 999;
      GetExitCodeProcess(pi.hProcess, out ex);
      if (ex == 259) { TerminateProcess(pi.hProcess, 1); }
      CloseHandle(pi.hThread);
      CloseHandle(pi.hProcess);
      return "PASS|CreateProcessAsUserW|" + ex;
    } finally {
      if (pLowSid != IntPtr.Zero) LocalFree(pLowSid);
      if (hRestricted != IntPtr.Zero) CloseHandle(hRestricted);
      if (hToken != IntPtr.Zero) CloseHandle(hToken);
    }
  }
}
`;

function evaluateWindowsOsIsolation({ pythonPath } = {}) {
  if (process.platform !== 'win32') {
    return {
      mechanism: 'WINDOWS_LOW_INTEGRITY_RESTRICTED_TOKEN',
      status: 'INCOMPATIBLE',
      reason: 'Non-Windows platform',
    };
  }
  if (!pythonPath) {
    throw new Error('pythonPath is required');
  }
  const cmdLine = `"${pythonPath}" -c "import sys; sys.exit(0)"`;
  const cmdB64 = Buffer.from(cmdLine, 'utf8').toString('base64');
  const script = `
$ErrorActionPreference = 'Stop';
Add-Type -TypeDefinition @"
${OS_ISOLATION_PROBE_CS}
"@;
$cmd = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${cmdB64}'));
$res = [GovIsolationProbe]::ProbeLowIntegrity($cmd);
Write-Output $res;
`;
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 }
    ).trim();
    const parts = out.split('|');
    if (parts[0] === 'PASS' && parts[2] === '0') {
      return {
        mechanism: 'WINDOWS_LOW_INTEGRITY_RESTRICTED_TOKEN',
        status: 'PASS',
        detail: out,
        exitCode: 0,
        note: 'Low-Integrity (S-1-16-4096) restricted token child exited 0; does NOT provide network isolation on its own.',
      };
    }
    return {
      mechanism: 'WINDOWS_LOW_INTEGRITY_RESTRICTED_TOKEN',
      status: parts[0] === 'PASS' ? 'FAIL' : 'INCOMPATIBLE',
      detail: out,
      win32Error: parts[0] === 'ERROR' ? Number(parts[2]) : null,
      exitCode: parts[0] === 'PASS' ? Number(parts[2]) : null,
      note: 'Observed Windows Low-Integrity Restricted Token probe result without overclaiming.',
    };
  } catch (err) {
    return {
      mechanism: 'WINDOWS_LOW_INTEGRITY_RESTRICTED_TOKEN',
      status: 'FAIL',
      detail: err.message,
      win32Error: null,
    };
  }
}

module.exports = {
  createSidecarRunner,
  evaluateWindowsOsIsolation,
};
