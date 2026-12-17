'use strict';

const { spawn, execFileSync } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');

const SUPERVISOR_STATES = Object.freeze({
  STOPPED: 'STOPPED',
  STARTING: 'STARTING',
  READY: 'READY',
  WORK_BLOCKED: 'WORK_BLOCKED',
  STOPPING: 'STOPPING',
  FAILED: 'FAILED',
});

const PROCESS_INSPECT_STATUS = Object.freeze({
  EXISTS: 'EXISTS',
  NOT_FOUND: 'NOT_FOUND',
  INSPECTION_ERROR: 'INSPECTION_ERROR',
});

const CLEANUP_OUTCOMES = Object.freeze({
  WORK_BLOCKED: 'WORK_BLOCKED',
  GRACEFUL_STOP_REQUESTED: 'GRACEFUL_STOP_REQUESTED',
  FORCED_TERMINATION: 'FORCED_TERMINATION',
  CLEANUP_VERIFIED: 'CLEANUP_VERIFIED',
  CLEANUP_FAILED: 'CLEANUP_FAILED',
  CLEANUP_VERIFICATION_FAILED: 'CLEANUP_VERIFICATION_FAILED',
  IDENTITY_MISMATCH_REFUSED: 'IDENTITY_MISMATCH_REFUSED',
});

// Win32 P/Invoke helper for:
// 1. Native process inspection (OpenProcess + GetExitCodeProcess + QueryFullProcessImageNameW + GetProcessTimes)
// 2. Exact creation FILETIME ticks & handle-bound identity verification + termination (0 ms tolerance)
// 3. Real Windows Job Object creation, CREATE_SUSPENDED spawn, AssignProcessToJobObject, IsProcessInJob,
//    verified ResumeThread (0xFFFFFFFF -> cleanup), and retained handle lifecycle.
// Note: Job Objects provide process lifecycle & cleanup only, NOT an OS security sandbox.
const WIN32_JOB_CS = `
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class GovJobHelper {
  [StructLayout(LayoutKind.Sequential)]
  public struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit;
    public long PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize;
    public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass;
    public uint SchedulingClass;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct IO_COUNTERS {
    public ulong ReadOperationCount;
    public ulong WriteOperationCount;
    public ulong OtherOperationCount;
    public ulong ReadTransferCount;
    public ulong WriteTransferCount;
    public ulong OtherTransferCount;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
    public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit;
    public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed;
    public UIntPtr PeakJobMemoryUsed;
  }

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
  public struct FILETIME {
    public uint dwLowDateTime;
    public uint dwHighDateTime;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo, uint cbJobObjectInfoLength);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool IsProcessInJob(IntPtr ProcessHandle, IntPtr JobHandle, out bool Result);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CreateProcessW(
    string lpApplicationName,
    StringBuilder lpCommandLine,
    IntPtr lpProcessAttributes,
    IntPtr lpThreadAttributes,
    bool bInheritHandles,
    uint dwCreationFlags,
    IntPtr lpEnvironment,
    string lpCurrentDirectory,
    ref STARTUPINFOW lpStartupInfo,
    out PROCESS_INFORMATION lpProcessInformation
  );

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint ResumeThread(IntPtr hThread);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool QueryFullProcessImageNameW(IntPtr hProcess, uint dwFlags, StringBuilder lpExeName, ref uint lpdwSize);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool GetProcessTimes(IntPtr hProcess, out FILETIME lpCreationTime, out FILETIME lpExitTime, out FILETIME lpKernelTime, out FILETIME lpUserTime);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool GetExitCodeProcess(IntPtr hHandle, out uint lpExitCode);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr hObject);

  public static string GetHandleExePath(IntPtr hProc) {
    var sb = new StringBuilder(1024);
    uint cap = (uint)sb.Capacity;
    if (!QueryFullProcessImageNameW(hProc, 0, sb, ref cap)) return null;
    return sb.ToString();
  }

  public static string GetHandleCreationFileTimeTicks(IntPtr hProc) {
    FILETIME cr, ex, kr, us;
    if (!GetProcessTimes(hProc, out cr, out ex, out kr, out us)) return null;
    long ft = ((long)cr.dwHighDateTime << 32) | (uint)cr.dwLowDateTime;
    return ft.ToString(System.Globalization.CultureInfo.InvariantCulture);
  }

  public static string GetHandleStartTimeUtc(IntPtr hProc) {
    FILETIME cr, ex, kr, us;
    if (!GetProcessTimes(hProc, out cr, out ex, out kr, out us)) return null;
    long ft = ((long)cr.dwHighDateTime << 32) | (uint)cr.dwLowDateTime;
    return DateTime.FromFileTimeUtc(ft).ToString("o");
  }

  public static bool VerifyIdentityOnHandle(IntPtr hProc, string expectedExePath, string expectedStartTimeUtc, string expectedFileTimeTicks) {
    if (string.IsNullOrEmpty(expectedExePath)) return false;
    string liveExe = GetHandleExePath(hProc);
    if (string.IsNullOrEmpty(liveExe)) return false;
    if (!string.Equals(Path.GetFullPath(expectedExePath), Path.GetFullPath(liveExe), StringComparison.OrdinalIgnoreCase)) return false;

    // Exact FILETIME ticks comparison when both originate from GetProcessTimes (0 tick tolerance).
    if (!string.IsNullOrEmpty(expectedFileTimeTicks)) {
      string liveTicks = GetHandleCreationFileTimeTicks(hProc);
      if (string.IsNullOrEmpty(liveTicks)) return false;
      return string.Equals(expectedFileTimeTicks, liveTicks, StringComparison.Ordinal);
    }

    // Exact UTC DateTime ticks comparison when ISO startTimeUtc is used (0 ms tolerance).
    if (string.IsNullOrEmpty(expectedStartTimeUtc)) return false;
    string liveStart = GetHandleStartTimeUtc(hProc);
    if (string.IsNullOrEmpty(liveStart)) return false;
    DateTime tExp, tLive;
    if (!DateTime.TryParse(expectedStartTimeUtc, null, System.Globalization.DateTimeStyles.RoundtripKind, out tExp)) return false;
    if (!DateTime.TryParse(liveStart, null, System.Globalization.DateTimeStyles.RoundtripKind, out tLive)) return false;
    return tExp.ToUniversalTime().Ticks == tLive.ToUniversalTime().Ticks;
  }

  public static bool LaunchSuspended(string cmdLine, string cwd, out PROCESS_INFORMATION pi, out int win32Error) {
    var si = new STARTUPINFOW();
    si.cb = (uint)Marshal.SizeOf(typeof(STARTUPINFOW));
    var sb = new StringBuilder(cmdLine, Math.Max(cmdLine.Length + 64, 512));
    string dir = string.IsNullOrEmpty(cwd) ? null : cwd;
    bool ok = CreateProcessW(null, sb, IntPtr.Zero, IntPtr.Zero, false, 0x08000004, IntPtr.Zero, dir, ref si, out pi);
    win32Error = ok ? 0 : Marshal.GetLastWin32Error();
    return ok;
  }

  public static bool ResumeOrCleanup(IntPtr hJob, IntPtr hProcess, IntPtr hThread, out uint prevSuspendCount, out int win32Error, out bool cleanedUp) {
    prevSuspendCount = ResumeThread(hThread);
    if (prevSuspendCount == 0xFFFFFFFFu) {
      win32Error = Marshal.GetLastWin32Error();
      TerminateJobObject(hJob, 1);
      TerminateProcess(hProcess, 1);
      WaitForSingleObject(hProcess, 3000);
      uint exCode;
      cleanedUp = GetExitCodeProcess(hProcess, out exCode) && exCode != 259u;
      CloseHandle(hThread);
      CloseHandle(hProcess);
      CloseHandle(hJob);
      return false;
    }
    win32Error = 0;
    cleanedUp = false;
    CloseHandle(hThread);
    return true;
  }

  public static object InspectProcessNative(uint pid) {
    // PROCESS_QUERY_LIMITED_INFORMATION (0x1000)
    IntPtr hProc = OpenProcess(0x1000u, false, pid);
    if (hProc == IntPtr.Zero) {
      int err = Marshal.GetLastWin32Error();
      if (err == 87) {
        return new { status = "NOT_FOUND", exists = false, win32Error = err };
      }
      string code = err == 5 ? "ACCESS_DENIED" : (err == 6 ? "INVALID_HANDLE" : "WIN32_OPEN_PROCESS_FAILED");
      return new { status = "INSPECTION_ERROR", exists = false, errorCode = code, win32Error = err };
    }
    try {
      uint exitCode;
      if (!GetExitCodeProcess(hProc, out exitCode)) {
        int err = Marshal.GetLastWin32Error();
        return new { status = "INSPECTION_ERROR", exists = false, errorCode = "WIN32_GET_EXIT_CODE_FAILED", win32Error = err };
      }
      if (exitCode != 259u) {
        return new { status = "NOT_FOUND", exists = false, exitCode = (int)exitCode };
      }

      var exeSb = new StringBuilder(1024);
      uint exeCap = (uint)exeSb.Capacity;
      if (!QueryFullProcessImageNameW(hProc, 0, exeSb, ref exeCap)) {
        int err = Marshal.GetLastWin32Error();
        return new { status = "INSPECTION_ERROR", exists = false, errorCode = "WIN32_QUERY_IMAGE_NAME_FAILED", win32Error = err };
      }
      string exe = exeSb.ToString();
      if (string.IsNullOrWhiteSpace(exe)) {
        return new { status = "INSPECTION_ERROR", exists = false, errorCode = "EMPTY_IMAGE_PATH", win32Error = 0 };
      }

      FILETIME cr, ex, kr, us;
      if (!GetProcessTimes(hProc, out cr, out ex, out kr, out us)) {
        int err = Marshal.GetLastWin32Error();
        return new { status = "INSPECTION_ERROR", exists = false, errorCode = "WIN32_GET_PROCESS_TIMES_FAILED", win32Error = err };
      }
      long ft = ((long)cr.dwHighDateTime << 32) | (uint)cr.dwLowDateTime;
      if (ft <= 0) {
        return new { status = "INSPECTION_ERROR", exists = false, errorCode = "INVALID_CREATION_FILETIME", win32Error = 0 };
      }
      string ticks = ft.ToString(System.Globalization.CultureInfo.InvariantCulture);
      string startUtc = DateTime.FromFileTimeUtc(ft).ToString("o");

      return new {
        status = "EXISTS",
        exists = true,
        pid = (int)pid,
        executablePath = exe,
        startTimeUtc = startUtc,
        creationFileTimeTicks = ticks
      };
    } finally {
      CloseHandle(hProc);
    }
  }

  public static string VerifyAndTerminateByPidHandle(uint pid, string expectedExePath, string expectedStartTimeUtc, string expectedFileTimeTicks) {
    // Open process handle once and perform BOTH identity verification and termination on that same handle.
    IntPtr hProc = OpenProcess(0x0001u | 0x1000u | 0x00100000u, false, pid);
    if (hProc == IntPtr.Zero) {
      int err = Marshal.GetLastWin32Error();
      if (err == 87) return "NOT_FOUND";
      if (err == 5) return "ACCESS_DENIED_5";
      return "OPEN_FAILED_" + err;
    }
    try {
      uint exitCode;
      if (GetExitCodeProcess(hProc, out exitCode) && exitCode != 259u) {
        return "ALREADY_EXITED";
      }
      if (!VerifyIdentityOnHandle(hProc, expectedExePath, expectedStartTimeUtc, expectedFileTimeTicks)) {
        return "IDENTITY_MISMATCH_REFUSED";
      }
      if (!TerminateProcess(hProc, 1)) {
        return "TERMINATE_FAILED_" + Marshal.GetLastWin32Error();
      }
      WaitForSingleObject(hProc, 3000);
      return "TERMINATED";
    } finally {
      CloseHandle(hProc);
    }
  }
}
`;

function canonicalPath(p) {
  if (!p || typeof p !== 'string') return '';
  return path.resolve(p).toLowerCase();
}

function verifyResumeThreadResult({ resumeResult, win32Error = 0, cleanupFn = null } = {}) {
  if (resumeResult === 0xFFFFFFFF || resumeResult === -1) {
    const cleanedUp = typeof cleanupFn === 'function' ? Boolean(cleanupFn()) : false;
    return {
      ok: false,
      errorCode: 'RESUME_THREAD_FAILED',
      win32Error,
      cleanedUp,
    };
  }
  return { ok: true, prevSuspendCount: resumeResult, win32Error: 0 };
}

function normalizeNativeInspectionPayload(parsed) {
  if (!parsed || typeof parsed !== 'object' || !Object.values(PROCESS_INSPECT_STATUS).includes(parsed.status)) {
    return {
      status: PROCESS_INSPECT_STATUS.INSPECTION_ERROR,
      exists: false,
      errorCode: 'MALFORMED_INSPECT_PAYLOAD',
    };
  }
  if (parsed.status === PROCESS_INSPECT_STATUS.EXISTS) {
    const hasPid = Number.isInteger(parsed.pid) && parsed.pid > 0;
    const hasExe = typeof parsed.executablePath === 'string' && parsed.executablePath.trim().length > 0;
    const hasTime =
      (typeof parsed.creationFileTimeTicks === 'string' && parsed.creationFileTimeTicks.trim().length > 0) ||
      (typeof parsed.startTimeUtc === 'string' && Number.isFinite(Date.parse(parsed.startTimeUtc)));
    if (!hasPid || !hasExe || !hasTime) {
      return {
        status: PROCESS_INSPECT_STATUS.INSPECTION_ERROR,
        exists: false,
        errorCode: 'INCOMPLETE_IDENTITY_FIELDS',
      };
    }
  }
  return parsed;
}

function defaultInspectProcessWindows(pid, execFileSyncFn = execFileSync) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { status: PROCESS_INSPECT_STATUS.INSPECTION_ERROR, exists: false, errorCode: 'INVALID_PID' };
  }
  const cmd = [
    `$ErrorActionPreference = 'Stop';`,
    `Add-Type -TypeDefinition @"\n${WIN32_JOB_CS}\n"@;`,
    `[GovJobHelper]::InspectProcessNative(${pid}) | ConvertTo-Json -Compress`,
  ].join(' ');
  try {
    const out = execFileSyncFn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd],
      { encoding: 'utf8', timeout: 6000, windowsHide: true }
    );
    const parsed = JSON.parse(String(out || '').trim());
    return normalizeNativeInspectionPayload(parsed);
  } catch (err) {
    return {
      status: PROCESS_INSPECT_STATUS.INSPECTION_ERROR,
      exists: false,
      errorCode: err && err.code === 'ENOENT' ? 'POWERSHELL_NOT_FOUND' : 'INSPECTION_COMMAND_FAILED',
      error: err ? err.message : 'unknown',
    };
  }
}

function defaultTerminateVerifiedWindows(pid, expectedIdentity, execFileSyncFn = execFileSync) {
  if (!expectedIdentity || !expectedIdentity.executablePath || (!expectedIdentity.creationFileTimeTicks && !expectedIdentity.startTimeUtc)) {
    return { terminated: false, outcome: CLEANUP_OUTCOMES.IDENTITY_MISMATCH_REFUSED, reason: 'INCOMPLETE_EXPECTED_IDENTITY' };
  }
  const exeB64 = Buffer.from(String(expectedIdentity.executablePath), 'utf8').toString('base64');
  const startB64 = Buffer.from(String(expectedIdentity.startTimeUtc || ''), 'utf8').toString('base64');
  const ticksB64 = Buffer.from(String(expectedIdentity.creationFileTimeTicks || ''), 'utf8').toString('base64');
  const psCmd = [
    `Add-Type -TypeDefinition @"\n${WIN32_JOB_CS}\n"@;`,
    `$exe = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${exeB64}'));`,
    `$st = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${startB64}'));`,
    `$tk = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${ticksB64}'));`,
    `[GovJobHelper]::VerifyAndTerminateByPidHandle(${pid}, $exe, $st, $tk)`,
  ].join(' ');

  try {
    const out = execFileSyncFn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
      { encoding: 'utf8', timeout: 6000, windowsHide: true }
    );
    const verdict = String(out || '').trim();
    if (verdict === 'TERMINATED' || verdict === 'ALREADY_EXITED' || verdict === 'NOT_FOUND') {
      return { terminated: true, outcome: CLEANUP_OUTCOMES.FORCED_TERMINATION, verdict };
    }
    if (verdict === 'IDENTITY_MISMATCH_REFUSED') {
      return { terminated: false, outcome: CLEANUP_OUTCOMES.IDENTITY_MISMATCH_REFUSED, verdict };
    }
    return { terminated: false, outcome: CLEANUP_OUTCOMES.CLEANUP_FAILED, verdict };
  } catch (err) {
    return {
      terminated: false,
      outcome: CLEANUP_OUTCOMES.CLEANUP_FAILED,
      errorCode: err && err.code === 'ENOENT' ? 'POWERSHELL_NOT_FOUND' : 'TERMINATE_COMMAND_FAILED',
      error: err ? err.message : 'unknown',
    };
  }
}

function identitiesMatch(expected, live) {
  if (!expected || !live) return false;
  if (live.status !== PROCESS_INSPECT_STATUS.EXISTS && live.exists !== true) return false;
  if (expected.pid !== live.pid) return false;
  if (!expected.executablePath || !live.executablePath) return false;
  if (canonicalPath(expected.executablePath) !== canonicalPath(live.executablePath)) {
    return false;
  }

  // Exact 64-bit FILETIME ticks comparison when both originate from GetProcessTimes (0 tick tolerance).
  if (expected.creationFileTimeTicks && live.creationFileTimeTicks) {
    return String(expected.creationFileTimeTicks) === String(live.creationFileTimeTicks);
  }

  // Exact UTC timestamp equality (0 ms tolerance) to prevent PID-reuse acceptance within 2 seconds.
  if (!expected.startTimeUtc || !live.startTimeUtc) return false;
  const t1 = Date.parse(expected.startTimeUtc);
  const t2 = Date.parse(live.startTimeUtc);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) {
    return false;
  }
  return t1 === t2;
}

function quoteWinArg(arg) {
  const s = String(arg);
  if (!/[\s"]/g.test(s) && s.length > 0) return s;
  return `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

// Default Windows Job-Object host: spawns child CREATE_SUSPENDED, assigns to Job Object
// (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) before ResumeThread, verifies IsProcessInJob,
// checks ResumeThread != 0xFFFFFFFF (cleaning up via retained handles if resume fails),
// retains hJob + hProcess for the complete lifecycle, and verifies exact FILETIME identity on handle.
function createWindowsJobProcessLauncher({ spawnFn = spawn } = {}) {
  return async function launchWithWindowsJobObject(command, args = [], spawnOptions = {}) {
    const cmdLine = [quoteWinArg(command), ...args.map(quoteWinArg)].join(' ');
    const cmdB64 = Buffer.from(cmdLine, 'utf8').toString('base64');
    const cwdB64 = spawnOptions.cwd ? Buffer.from(String(spawnOptions.cwd), 'utf8').toString('base64') : '';

    const psHostScript = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
${WIN32_JOB_CS}
"@
$cmdLine = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${cmdB64}'))
$cwd = if ('${cwdB64}' -ne '') { [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${cwdB64}')) } else { $null }
$hJob = [GovJobHelper]::CreateJobObjectW([IntPtr]::Zero, $null)
if ($hJob -eq [IntPtr]::Zero) {
  @{ event='ERROR'; code='JOB_CREATE_FAILED'; win32Error=[System.Runtime.InteropServices.Marshal]::GetLastWin32Error() } | ConvertTo-Json -Compress
  exit 1
}
$info = New-Object GovJobHelper+JOBOBJECT_EXTENDED_LIMIT_INFORMATION
$info.BasicLimitInformation.LimitFlags = 0x2000
$sz = [uint32][System.Runtime.InteropServices.Marshal]::SizeOf($info)
if (-not [GovJobHelper]::SetInformationJobObject($hJob, 9, [ref]$info, $sz)) {
  $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
  [GovJobHelper]::CloseHandle($hJob) | Out-Null
  @{ event='ERROR'; code='JOB_SET_LIMIT_FAILED'; win32Error=$err } | ConvertTo-Json -Compress
  exit 1
}
$pi = New-Object GovJobHelper+PROCESS_INFORMATION
$launchErr = 0
if (-not [GovJobHelper]::LaunchSuspended($cmdLine, $cwd, [ref]$pi, [ref]$launchErr)) {
  [GovJobHelper]::CloseHandle($hJob) | Out-Null
  @{ event='ERROR'; code=('CREATE_PROCESS_FAILED_' + $launchErr); win32Error=$launchErr } | ConvertTo-Json -Compress
  exit 1
}
$assigned = [GovJobHelper]::AssignProcessToJobObject($hJob, $pi.hProcess)
$inJob = $false
if ($assigned) { [GovJobHelper]::IsProcessInJob($pi.hProcess, $hJob, [ref]$inJob) | Out-Null }
if (-not $assigned -or -not $inJob) {
  $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
  [GovJobHelper]::TerminateProcess($pi.hProcess, 1) | Out-Null
  [GovJobHelper]::CloseHandle($pi.hThread) | Out-Null
  [GovJobHelper]::CloseHandle($pi.hProcess) | Out-Null
  [GovJobHelper]::CloseHandle($hJob) | Out-Null
  @{ event='ERROR'; code='JOB_ASSIGN_FAILED'; win32Error=$err } | ConvertTo-Json -Compress
  exit 1
}
$exePath = [GovJobHelper]::GetHandleExePath($pi.hProcess)
$startUtc = [GovJobHelper]::GetHandleStartTimeUtc($pi.hProcess)
$fileTicks = [GovJobHelper]::GetHandleCreationFileTimeTicks($pi.hProcess)
if ([string]::IsNullOrEmpty($exePath) -or [string]::IsNullOrEmpty($startUtc) -or [string]::IsNullOrEmpty($fileTicks)) {
  [GovJobHelper]::TerminateProcess($pi.hProcess, 1) | Out-Null
  [GovJobHelper]::CloseHandle($pi.hThread) | Out-Null
  [GovJobHelper]::CloseHandle($pi.hProcess) | Out-Null
  [GovJobHelper]::CloseHandle($hJob) | Out-Null
  @{ event='ERROR'; code='IDENTITY_UNVERIFIED' } | ConvertTo-Json -Compress
  exit 1
}
$prevSuspend = [uint32]0
$resumeErr = 0
$resumeCleaned = $false
if (-not [GovJobHelper]::ResumeOrCleanup($hJob, $pi.hProcess, $pi.hThread, [ref]$prevSuspend, [ref]$resumeErr, [ref]$resumeCleaned)) {
  @{ event='ERROR'; code='RESUME_THREAD_FAILED'; win32Error=$resumeErr; cleanedUp=$resumeCleaned } | ConvertTo-Json -Compress
  exit 1
}
@{ event='STARTED'; pid=[int]$pi.dwProcessId; executablePath=$exePath; startTimeUtc=$startUtc; creationFileTimeTicks=$fileTicks; jobObjectAttached=$true; inJobVerified=$true } | ConvertTo-Json -Compress
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line -eq 'TERMINATE') {
    $verified = [GovJobHelper]::VerifyIdentityOnHandle($pi.hProcess, $exePath, $startUtc, $fileTicks)
    if ($verified) {
      [GovJobHelper]::TerminateJobObject($hJob, 1) | Out-Null
      [GovJobHelper]::WaitForSingleObject($pi.hProcess, 3000) | Out-Null
    }
    $exCode = [uint32]0
    $gotExit = [GovJobHelper]::GetExitCodeProcess($pi.hProcess, [ref]$exCode)
    $exited = ($gotExit -and $exCode -ne 259)
    [GovJobHelper]::CloseHandle($pi.hProcess) | Out-Null
    [GovJobHelper]::CloseHandle($hJob) | Out-Null
    @{ event='TERMINATED'; exited=$exited; verifiedOnHandle=$verified } | ConvertTo-Json -Compress
    [Console]::Out.Flush()
    exit 0
  }
}
[GovJobHelper]::CloseHandle($pi.hProcess) | Out-Null
[GovJobHelper]::CloseHandle($hJob) | Out-Null
`;

    const host = spawnFn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psHostScript],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
    );

    const rl = readline.createInterface({ input: host.stdout });
    const started = await new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };
      rl.once('line', (line) => {
        try {
          done(JSON.parse(line.trim()));
        } catch {
          done({ event: 'ERROR', code: 'MALFORMED_JOB_HOST_OUTPUT' });
        }
      });
      host.once('exit', (code) => done({ event: 'ERROR', code: `JOB_HOST_EXITED_${code}` }));
      setTimeout(() => done({ event: 'ERROR', code: 'JOB_HOST_TIMEOUT' }), 8000);
    });

    if (!started || started.event !== 'STARTED') {
      try { host.kill('SIGKILL'); } catch { /* ignore */ }
      rl.close();
      return {
        error: started ? started.code : 'JOB_LAUNCH_FAILED',
        win32Error: started && started.win32Error ? started.win32Error : null,
        cleanedUp: started && typeof started.cleanedUp === 'boolean' ? started.cleanedUp : null,
      };
    }

    const terminateViaRetainedHandle = () => new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (!settled) {
          settled = true;
          rl.close();
          resolve(val);
        }
      };
      rl.once('line', (line) => {
        try {
          done(JSON.parse(line.trim()));
        } catch {
          done({ event: 'TERMINATED', exited: false, verifiedOnHandle: false });
        }
      });
      host.once('exit', () => done({ event: 'TERMINATED', exited: true, verifiedOnHandle: true }));
      try {
        host.stdin.write('TERMINATE\n');
      } catch {
        done({ event: 'TERMINATED', exited: false, verifiedOnHandle: false });
      }
      setTimeout(() => done({ event: 'TERMINATED', exited: false, verifiedOnHandle: false }), 5000);
    });

    return {
      pid: started.pid,
      executablePath: started.executablePath,
      startTimeUtc: started.startTimeUtc,
      creationFileTimeTicks: started.creationFileTimeTicks || null,
      jobObjectAttached: true,
      inJobVerified: Boolean(started.inJobVerified),
      kill: () => {
        try { host.stdin.write('TERMINATE\n'); } catch { /* ignore */ }
        return true;
      },
      terminateViaRetainedHandle,
      hostProcess: host,
      once: (ev, fn) => host.once(ev, fn),
      removeListener: (ev, fn) => host.removeListener(ev, fn),
    };
  };
}

function createRuntimeSupervisor({
  admissionController,
  spawnFn = null,
  inspectProcessFn = (pid) => defaultInspectProcessWindows(pid),
  attachJobObjectFn = null,
  resumeFn = null,
  terminateProcessFn = (pid, expected) => defaultTerminateVerifiedWindows(pid, expected),
  requireJobObject = process.platform === 'win32',
  gracefulStopTimeoutMs = 3000,
  nowMsFn = () => Date.now(),
  auditSink = null,
} = {}) {
  if (!admissionController) {
    throw new Error('admissionController is required');
  }

  const useDefaultWinJobLauncher = !spawnFn && process.platform === 'win32';
  const winJobLauncher = useDefaultWinJobLauncher ? createWindowsJobProcessLauncher() : null;

  let state = SUPERVISOR_STATES.STOPPED;
  let ownedChild = null;
  let ownedChildHandle = null;
  let activeProfile = null;
  let workBlocked = false;
  const auditLog = [];

  function recordAudit(eventType, details = {}) {
    const entry = {
      timestampUtc: new Date(nowMsFn()).toISOString(),
      eventType,
      state,
      ...details,
    };
    auditLog.push(entry);
    if (typeof auditSink === 'function') {
      auditSink(entry);
    }
    return entry;
  }

  async function cleanupOwnedChild({ reason = 'stop', graceful = true } = {}) {
    if (!ownedChild) {
      state = SUPERVISOR_STATES.STOPPED;
      return { outcome: CLEANUP_OUTCOMES.CLEANUP_VERIFIED, details: 'NO_ACTIVE_CHILD' };
    }

    const identity = { ...ownedChild };
    const handle = ownedChildHandle;
    const steps = [];

    // Retained-handle Win32 Job Object termination path (zero PID-reopen TOCTOU)
    if (handle && typeof handle.terminateViaRetainedHandle === 'function') {
      steps.push(CLEANUP_OUTCOMES.GRACEFUL_STOP_REQUESTED);
      recordAudit('JOB_HANDLE_TERMINATE_REQUESTED', { pid: identity.pid, reason });
      const res = await handle.terminateViaRetainedHandle();
      const post = inspectProcessFn(identity.pid);
      if (!post || post.status === PROCESS_INSPECT_STATUS.INSPECTION_ERROR) {
        state = SUPERVISOR_STATES.FAILED;
        recordAudit('CLEANUP_VERIFICATION_FAILED', { pid: identity.pid, post, res });
        return { outcome: CLEANUP_OUTCOMES.CLEANUP_VERIFICATION_FAILED, steps, post };
      }
      if (res && res.exited && post.status === PROCESS_INSPECT_STATUS.NOT_FOUND) {
        ownedChild = null;
        ownedChildHandle = null;
        state = SUPERVISOR_STATES.STOPPED;
        recordAudit('CLEANUP_VERIFIED', { pid: identity.pid, via: 'retained_job_handle' });
        return { outcome: CLEANUP_OUTCOMES.CLEANUP_VERIFIED, steps };
      }
      state = SUPERVISOR_STATES.FAILED;
      recordAudit('CLEANUP_FAILED', { pid: identity.pid, res, post });
      return { outcome: CLEANUP_OUTCOMES.CLEANUP_FAILED, steps, pid: identity.pid };
    }

    if (graceful && handle && typeof handle.kill === 'function') {
      steps.push(CLEANUP_OUTCOMES.GRACEFUL_STOP_REQUESTED);
      recordAudit('GRACEFUL_STOP_REQUESTED', { pid: identity.pid, reason });
      try {
        handle.kill('SIGTERM');
      } catch {
        // Proceed to inspection
      }

      const deadline = Date.now() + gracefulStopTimeoutMs;
      while (Date.now() < deadline) {
        const live = inspectProcessFn(identity.pid);
        if (live && live.status === PROCESS_INSPECT_STATUS.NOT_FOUND) {
          ownedChild = null;
          ownedChildHandle = null;
          state = SUPERVISOR_STATES.STOPPED;
          recordAudit('CLEANUP_VERIFIED', { pid: identity.pid, via: 'graceful' });
          return { outcome: CLEANUP_OUTCOMES.CLEANUP_VERIFIED, steps };
        }
        if (live && live.status === PROCESS_INSPECT_STATUS.INSPECTION_ERROR) {
          state = SUPERVISOR_STATES.FAILED;
          recordAudit('CLEANUP_VERIFICATION_FAILED', { pid: identity.pid, live });
          return { outcome: CLEANUP_OUTCOMES.CLEANUP_VERIFICATION_FAILED, steps, live };
        }
        await new Promise((r) => setTimeout(r, 50));
      }
    }

    const liveBeforeForce = inspectProcessFn(identity.pid);
    if (!liveBeforeForce || liveBeforeForce.status === PROCESS_INSPECT_STATUS.INSPECTION_ERROR) {
      state = SUPERVISOR_STATES.FAILED;
      recordAudit('CLEANUP_VERIFICATION_FAILED', { pid: identity.pid, live: liveBeforeForce });
      return { outcome: CLEANUP_OUTCOMES.CLEANUP_VERIFICATION_FAILED, steps, live: liveBeforeForce };
    }
    if (liveBeforeForce.status === PROCESS_INSPECT_STATUS.NOT_FOUND) {
      ownedChild = null;
      ownedChildHandle = null;
      state = SUPERVISOR_STATES.STOPPED;
      recordAudit('CLEANUP_VERIFIED', { pid: identity.pid, via: 'already_exited' });
      return { outcome: CLEANUP_OUTCOMES.CLEANUP_VERIFIED, steps };
    }

    if (!identitiesMatch(identity, liveBeforeForce)) {
      recordAudit('IDENTITY_MISMATCH_REFUSED', {
        expected: identity,
        observed: liveBeforeForce,
        reason,
      });
      ownedChild = null;
      ownedChildHandle = null;
      state = SUPERVISOR_STATES.STOPPED;
      return {
        outcome: CLEANUP_OUTCOMES.IDENTITY_MISMATCH_REFUSED,
        steps,
        expected: identity,
        observed: liveBeforeForce,
      };
    }

    steps.push(CLEANUP_OUTCOMES.FORCED_TERMINATION);
    recordAudit('FORCED_TERMINATION', { pid: identity.pid, reason });
    const termRes = await Promise.resolve(terminateProcessFn(identity.pid, identity));

    if (termRes && termRes.outcome === CLEANUP_OUTCOMES.IDENTITY_MISMATCH_REFUSED) {
      recordAudit('IDENTITY_MISMATCH_REFUSED', { expected: identity, termRes });
      ownedChild = null;
      ownedChildHandle = null;
      state = SUPERVISOR_STATES.STOPPED;
      return { outcome: CLEANUP_OUTCOMES.IDENTITY_MISMATCH_REFUSED, steps };
    }

    const postLive = inspectProcessFn(identity.pid);
    if (!postLive || postLive.status === PROCESS_INSPECT_STATUS.INSPECTION_ERROR) {
      state = SUPERVISOR_STATES.FAILED;
      recordAudit('CLEANUP_VERIFICATION_FAILED', { pid: identity.pid, postLive, termRes });
      return { outcome: CLEANUP_OUTCOMES.CLEANUP_VERIFICATION_FAILED, steps, postLive };
    }
    if (postLive.status === PROCESS_INSPECT_STATUS.NOT_FOUND) {
      ownedChild = null;
      ownedChildHandle = null;
      state = SUPERVISOR_STATES.STOPPED;
      recordAudit('CLEANUP_VERIFIED', { pid: identity.pid, via: 'forced' });
      return { outcome: CLEANUP_OUTCOMES.CLEANUP_VERIFIED, steps };
    }

    state = SUPERVISOR_STATES.FAILED;
    recordAudit('CLEANUP_FAILED', { pid: identity.pid, postLive, termRes });
    return { outcome: CLEANUP_OUTCOMES.CLEANUP_FAILED, steps, pid: identity.pid };
  }

  async function start({
    profile = 'GPU_Q4',
    command,
    args = [],
    spawnOptions = {},
    timeoutMs = 10000,
    signal = null,
    readyProbeFn = async () => true,
  } = {}) {
    if (ownedChild) {
      throw new Error('Owned runtime child is already active');
    }
    if (!command) {
      throw new Error('command is required');
    }

    state = SUPERVISOR_STATES.STARTING;
    activeProfile = profile;
    workBlocked = false;

    const preReport = admissionController.evaluatePreStart({ profile });
    if (!preReport.admitted) {
      state = SUPERVISOR_STATES.STOPPED;
      recordAudit('ADMISSION_BLOCKED_PRE_START', { profile, report: preReport });
      return { ok: false, reason: 'RESOURCE_BLOCKED', report: preReport };
    }

    if (signal && signal.aborted) {
      state = SUPERVISOR_STATES.STOPPED;
      recordAudit('STARTUP_CANCELLED_BEFORE_SPAWN', { profile });
      return { ok: false, reason: 'CANCELLED' };
    }

    let child;
    try {
      child = winJobLauncher
        ? await winJobLauncher(command, args, spawnOptions)
        : spawnFn(command, args, spawnOptions);
    } catch (err) {
      state = SUPERVISOR_STATES.FAILED;
      recordAudit('SPAWN_FAILED', { error: err.message });
      return { ok: false, reason: 'SPAWN_FAILED', error: err.message };
    }

    if (!child || child.error || !Number.isInteger(child.pid) || child.pid <= 0) {
      state = SUPERVISOR_STATES.FAILED;
      recordAudit('SPAWN_FAILED', {
        error: child ? child.error : 'INVALID_PID',
        win32Error: child ? child.win32Error : null,
        cleanedUp: child ? child.cleanedUp : null,
      });
      return {
        ok: false,
        reason: child && child.error ? child.error : 'SPAWN_FAILED',
        win32Error: child && child.win32Error ? child.win32Error : null,
        cleanedUp: child && typeof child.cleanedUp === 'boolean' ? child.cleanedUp : null,
      };
    }

    let verifiedExe = child.executablePath || null;
    let verifiedStart = child.startTimeUtc || null;
    let verifiedTicks = child.creationFileTimeTicks || null;
    if (!verifiedExe || !verifiedStart) {
      const inspected = inspectProcessFn(child.pid);
      if (inspected && inspected.status === PROCESS_INSPECT_STATUS.EXISTS) {
        verifiedExe = inspected.executablePath || null;
        verifiedStart = inspected.startTimeUtc || null;
        verifiedTicks = inspected.creationFileTimeTicks || verifiedTicks;
      }
    }

    // Never fabricate identity when executablePath or startTimeUtc is unavailable.
    if (!verifiedExe || !verifiedStart) {
      ownedChild = { pid: child.pid, executablePath: verifiedExe, startTimeUtc: verifiedStart };
      ownedChildHandle = child;
      if (typeof child.terminateViaRetainedHandle === 'function') {
        await child.terminateViaRetainedHandle();
      } else if (typeof child.kill === 'function') {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
      ownedChild = null;
      ownedChildHandle = null;
      state = SUPERVISOR_STATES.FAILED;
      recordAudit('IDENTITY_UNVERIFIED', { pid: child.pid });
      return { ok: false, reason: 'IDENTITY_UNVERIFIED' };
    }

    ownedChild = {
      pid: child.pid,
      executablePath: verifiedExe,
      startTimeUtc: verifiedStart,
      creationFileTimeTicks: verifiedTicks,
      startedAtMs: nowMsFn(),
      jobObjectAttached: Boolean(child.jobObjectAttached),
      inJobVerified: Boolean(child.inJobVerified),
    };
    ownedChildHandle = child;

    if (!ownedChild.jobObjectAttached && typeof attachJobObjectFn === 'function') {
      try {
        const attached = await Promise.resolve(attachJobObjectFn(child.pid));
        ownedChild.jobObjectAttached = Boolean(attached);
        ownedChild.inJobVerified = Boolean(attached);
      } catch (err) {
        ownedChild.jobObjectAttached = false;
        recordAudit('JOB_OBJECT_ATTACH_FAILED', { pid: child.pid, error: err.message });
      }
    }

    if (requireJobObject && !ownedChild.jobObjectAttached) {
      const cleanup = await cleanupOwnedChild({ reason: 'job_object_required_failed' });
      state = SUPERVISOR_STATES.FAILED;
      recordAudit('JOB_OBJECT_REQUIRED_FAILED', { pid: child.pid, cleanup });
      return { ok: false, reason: 'JOB_OBJECT_REQUIRED_FAILED', cleanup };
    }

    if (typeof resumeFn === 'function') {
      const rOut = await Promise.resolve(resumeFn(child));
      const verdict = verifyResumeThreadResult({
        resumeResult: rOut && typeof rOut === 'object' ? rOut.resumeResult : rOut,
        win32Error: rOut && typeof rOut === 'object' ? rOut.win32Error : 0,
      });
      if (!verdict.ok) {
        const cleanup = await cleanupOwnedChild({ reason: 'resume_thread_failed', graceful: false });
        state = SUPERVISOR_STATES.FAILED;
        const failedReason = cleanup.outcome === CLEANUP_OUTCOMES.CLEANUP_VERIFIED
          ? 'RESUME_THREAD_FAILED'
          : 'RESUME_FAILED_CLEANUP_FAILED';
        recordAudit(failedReason, { pid: child.pid, win32Error: verdict.win32Error, cleanup });
        return {
          ok: false,
          reason: failedReason,
          win32Error: verdict.win32Error,
          cleanup,
        };
      }
    }

    let exitedEarly = false;
    let earlyExitCode = null;
    const onExit = (code) => {
      exitedEarly = true;
      earlyExitCode = code;
    };
    if (typeof child.once === 'function') {
      child.once('exit', onExit);
    }

    let cancelled = false;
    const onAbort = () => {
      cancelled = true;
    };
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      const startDeadline = Date.now() + timeoutMs;
      let isReady = false;
      while (Date.now() < startDeadline) {
        if (cancelled || (signal && signal.aborted)) {
          const cleanup = await cleanupOwnedChild({ reason: 'cancelled' });
          recordAudit('STARTUP_CANCELLED', { cleanup });
          return { ok: false, reason: 'CANCELLED', cleanup };
        }
        if (exitedEarly) {
          ownedChild = null;
          ownedChildHandle = null;
          state = SUPERVISOR_STATES.FAILED;
          recordAudit('ABNORMAL_CHILD_EXIT_DURING_STARTUP', { exitCode: earlyExitCode });
          return { ok: false, reason: 'ABNORMAL_EXIT', exitCode: earlyExitCode };
        }
        try {
          isReady = await Promise.resolve(readyProbeFn(child));
          if (isReady) break;
        } catch (err) {
          const cleanup = await cleanupOwnedChild({ reason: 'ready_probe_error' });
          state = SUPERVISOR_STATES.FAILED;
          recordAudit('STARTUP_PROBE_FAILED', { error: err.message, cleanup });
          return { ok: false, reason: 'STARTUP_FAILED', error: err.message, cleanup };
        }
        await new Promise((r) => setTimeout(r, 25));
      }

      if (!isReady) {
        const cleanup = await cleanupOwnedChild({ reason: 'startup_timeout' });
        state = SUPERVISOR_STATES.FAILED;
        recordAudit('STARTUP_TIMEOUT', { timeoutMs, cleanup });
        return { ok: false, reason: 'STARTUP_TIMEOUT', cleanup };
      }

      const recheckReport = admissionController.evaluateStartupRecheck({
        profile,
        trackedPids: [process.pid, ownedChild.pid],
      });
      if (!recheckReport.admitted) {
        const cleanup = await cleanupOwnedChild({ reason: 'startup_recheck_failed' });
        recordAudit('ADMISSION_BLOCKED_STARTUP_RECHECK', { report: recheckReport, cleanup });
        return { ok: false, reason: 'RESOURCE_BLOCKED', report: recheckReport, cleanup };
      }

      state = SUPERVISOR_STATES.READY;
      recordAudit('RUNTIME_READY', { pid: ownedChild.pid, profile, jobObjectAttached: ownedChild.jobObjectAttached });
      return { ok: true, pid: ownedChild.pid, identity: { ...ownedChild }, report: recheckReport };
    } finally {
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      if (typeof child.removeListener === 'function') {
        child.removeListener('exit', onExit);
      }
    }
  }

  async function beforeWorkUnit({ profile = activeProfile || 'GPU_Q4' } = {}) {
    if (!ownedChild || state !== SUPERVISOR_STATES.READY) {
      return { ok: false, reason: 'RUNTIME_NOT_READY', workBlocked };
    }
    const report = admissionController.evaluatePreWork({
      profile,
      trackedPids: [process.pid, ownedChild.pid],
    });
    if (!report.admitted) {
      workBlocked = true;
      state = SUPERVISOR_STATES.WORK_BLOCKED;
      recordAudit('WORK_BLOCKED_RESOURCE_PRESSURE', { profile, report });
      const cleanup = await cleanupOwnedChild({ reason: 'resource_pressure_during_operation' });
      return {
        ok: false,
        reason: 'RESOURCE_BLOCKED',
        workBlocked: true,
        report,
        cleanup,
      };
    }
    return { ok: true, report };
  }

  async function stop(reason = 'requested_stop') {
    state = SUPERVISOR_STATES.STOPPING;
    return cleanupOwnedChild({ reason, graceful: true });
  }

  async function shutdown() {
    return stop('application_shutdown');
  }

  return {
    start,
    beforeWorkUnit,
    stop,
    shutdown,
    getState: () => state,
    getOwnedChild: () => (ownedChild ? { ...ownedChild } : null),
    isWorkBlocked: () => workBlocked,
    getAuditLog: () => auditLog.map((e) => ({ ...e })),
  };
}

module.exports = {
  SUPERVISOR_STATES,
  PROCESS_INSPECT_STATUS,
  CLEANUP_OUTCOMES,
  identitiesMatch,
  verifyResumeThreadResult,
  normalizeNativeInspectionPayload,
  defaultInspectProcessWindows,
  defaultTerminateVerifiedWindows,
  createWindowsJobProcessLauncher,
  createRuntimeSupervisor,
};
