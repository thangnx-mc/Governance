'use strict';

const { spawn, execFileSync } = require('node:child_process');
const path = require('node:path');

const SUPERVISOR_STATES = Object.freeze({
  STOPPED: 'STOPPED',
  STARTING: 'STARTING',
  READY: 'READY',
  WORK_BLOCKED: 'WORK_BLOCKED',
  STOPPING: 'STOPPING',
  FAILED: 'FAILED',
});

const CLEANUP_OUTCOMES = Object.freeze({
  WORK_BLOCKED: 'WORK_BLOCKED',
  GRACEFUL_STOP_REQUESTED: 'GRACEFUL_STOP_REQUESTED',
  FORCED_TERMINATION: 'FORCED_TERMINATION',
  CLEANUP_VERIFIED: 'CLEANUP_VERIFIED',
  CLEANUP_FAILED: 'CLEANUP_FAILED',
  IDENTITY_MISMATCH_REFUSED: 'IDENTITY_MISMATCH_REFUSED',
});

const WIN32_JOB_CS = `
using System;
using System.Runtime.InteropServices;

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

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo, uint cbJobObjectInfoLength);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr hObject);

  public static bool VerifyAndTerminate(uint pid, string expectedExePath) {
    IntPtr hProc = OpenProcess(0x0001 | 0x0400 | 0x1000, false, pid);
    if (hProc == IntPtr.Zero) return false;
    try {
      return TerminateProcess(hProc, 1);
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

function defaultInspectProcessWindows(pid, execFileSyncFn = execFileSync) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { exists: false };
  }
  const cmd = `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if (-not $p) { '{"exists":false}' } else { $st=$null; try { $st=$p.StartTime.ToUniversalTime().ToString('o') } catch {}; $exe=$null; try { $exe=$p.Path } catch {}; @{ exists=$true; pid=[int]$p.Id; executablePath=$exe; startTimeUtc=$st } | ConvertTo-Json -Compress }`;
  try {
    const out = execFileSyncFn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd],
      { encoding: 'utf8', timeout: 5000, windowsHide: true }
    );
    return JSON.parse(String(out || '').trim());
  } catch (err) {
    return { exists: false, error: err.message };
  }
}

function defaultTerminateVerifiedWindows(pid, expectedIdentity, execFileSyncFn = execFileSync) {
  const live = defaultInspectProcessWindows(pid, execFileSyncFn);
  if (!live || !live.exists) {
    return { terminated: true, alreadyExited: true };
  }
  if (!identitiesMatch(expectedIdentity, live)) {
    return {
      terminated: false,
      outcome: CLEANUP_OUTCOMES.IDENTITY_MISMATCH_REFUSED,
      liveIdentity: live,
    };
  }
  const psCmd = `Add-Type -TypeDefinition @"\n${WIN32_JOB_CS}\n"@; [GovJobHelper]::VerifyAndTerminate(${pid}, '')`;
  try {
    const out = execFileSyncFn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
      { encoding: 'utf8', timeout: 5000, windowsHide: true }
    );
    const ok = String(out || '').trim().toLowerCase() === 'true';
    return { terminated: ok, outcome: ok ? CLEANUP_OUTCOMES.FORCED_TERMINATION : CLEANUP_OUTCOMES.CLEANUP_FAILED };
  } catch (err) {
    return { terminated: false, outcome: CLEANUP_OUTCOMES.CLEANUP_FAILED, error: err.message };
  }
}

function identitiesMatch(expected, live) {
  if (!expected || !live || !live.exists) return false;
  if (expected.pid !== live.pid) return false;
  if (expected.executablePath && live.executablePath) {
    if (canonicalPath(expected.executablePath) !== canonicalPath(live.executablePath)) {
      return false;
    }
  } else if (expected.executablePath || live.executablePath) {
    return false;
  }
  if (expected.startTimeUtc && live.startTimeUtc) {
    const t1 = Date.parse(expected.startTimeUtc);
    const t2 = Date.parse(live.startTimeUtc);
    if (!Number.isFinite(t1) || !Number.isFinite(t2) || Math.abs(t1 - t2) > 2000) {
      return false;
    }
  }
  return true;
}

function defaultSpawnChild(command, args = [], options = {}) {
  return spawn(command, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    ...options,
  });
}

function createRuntimeSupervisor({
  admissionController,
  spawnFn = defaultSpawnChild,
  inspectProcessFn = (pid) => defaultInspectProcessWindows(pid),
  attachJobObjectFn = null,
  terminateProcessFn = (pid, expected) => defaultTerminateVerifiedWindows(pid, expected),
  gracefulStopTimeoutMs = 3000,
  nowMsFn = () => Date.now(),
  auditSink = null,
} = {}) {
  if (!admissionController) {
    throw new Error('admissionController is required');
  }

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

    if (graceful && handle && typeof handle.kill === 'function') {
      steps.push(CLEANUP_OUTCOMES.GRACEFUL_STOP_REQUESTED);
      recordAudit('GRACEFUL_STOP_REQUESTED', { pid: identity.pid, reason });
      try {
        handle.kill('SIGTERM');
      } catch {
        // Proceed to identity-verified inspection
      }

      const deadline = Date.now() + gracefulStopTimeoutMs;
      while (Date.now() < deadline) {
        const live = inspectProcessFn(identity.pid);
        if (!live || !live.exists) {
          ownedChild = null;
          ownedChildHandle = null;
          state = SUPERVISOR_STATES.STOPPED;
          recordAudit('CLEANUP_VERIFIED', { pid: identity.pid, via: 'graceful' });
          return { outcome: CLEANUP_OUTCOMES.CLEANUP_VERIFIED, steps };
        }
        await new Promise((r) => setTimeout(r, 50));
      }
    }

    const liveBeforeForce = inspectProcessFn(identity.pid);
    if (!liveBeforeForce || !liveBeforeForce.exists) {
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
    if (!postLive || !postLive.exists) {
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
      child = spawnFn(command, args, spawnOptions);
    } catch (err) {
      state = SUPERVISOR_STATES.FAILED;
      recordAudit('SPAWN_FAILED', { error: err.message });
      return { ok: false, reason: 'SPAWN_FAILED', error: err.message };
    }

    if (!child || !Number.isInteger(child.pid) || child.pid <= 0) {
      state = SUPERVISOR_STATES.FAILED;
      recordAudit('SPAWN_INVALID_PID', {});
      return { ok: false, reason: 'SPAWN_FAILED' };
    }

    const inspected = inspectProcessFn(child.pid);
    ownedChild = {
      pid: child.pid,
      executablePath: (inspected && inspected.executablePath) || command,
      startTimeUtc: (inspected && inspected.startTimeUtc) || new Date(nowMsFn()).toISOString(),
      startedAtMs: nowMsFn(),
      jobObjectAttached: false,
    };
    ownedChildHandle = child;

    if (typeof attachJobObjectFn === 'function') {
      try {
        const attached = await Promise.resolve(attachJobObjectFn(child.pid));
        ownedChild.jobObjectAttached = Boolean(attached);
      } catch (err) {
        recordAudit('JOB_OBJECT_ATTACH_FAILED', { pid: child.pid, error: err.message });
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
      recordAudit('RUNTIME_READY', { pid: ownedChild.pid, profile });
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
      // Blocking new work is distinct from stopping/unloading and does not itself free memory.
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
  CLEANUP_OUTCOMES,
  identitiesMatch,
  defaultInspectProcessWindows,
  defaultTerminateVerifiedWindows,
  createRuntimeSupervisor,
};
