import { execFileSync } from 'node:child_process';
import type { JobRunResult, ValidationProfileRegistry } from './windows-job-runner.ts';

/**
 * Internal-only Windows Job Object runner with test/failure-injection and PID observation hooks.
 * NOT exported from `packages/core/src/index.ts`.
 */

export type JobRunnerTestFailMode =
  | 'CREATE_FAILED'
  | 'SET_INFO_FAILED'
  | 'ASSIGN_FAILED'
  | 'ASSIGN_FAILED_TASKKILL_FAILED'
  | 'ASSIGN_FAILED_UNCONFIRMED'
  | 'TERMINATE_JOB_FAILED'
  | 'TERMINATE_JOB_FAILED_FALLBACK_FAILED';

export interface FallbackHelperTestOverride {
  executable: string;
  args: string[];
  timeoutMs?: number;
  initialKillWaitMs?: number;
  preKillDelayMs?: number;
  simulateKillFailure?: boolean;
  simulateInitialWaitTimeout?: boolean;
  simulateForceTerminateFailure?: boolean;
  simulateWin32OpenProcessFailure?: boolean;
  simulateWin32TerminateProcessFailure?: boolean;
  simulateWin32CloseHandleFailure?: boolean;
  simulateDisposeFailure?: boolean;
  simulateObserverFailure?: boolean;
}

export interface SecondaryHelperTestOverride {
  executable: string;
  args: string[];
  timeoutMs?: number;
  initialKillWaitMs?: number;
  fallbackTimeoutMs?: number;
  preKillDelayMs?: number;
  simulateKillFailure?: boolean;
  simulateInitialWaitTimeout?: boolean;
  simulateFallbackKillFailure?: boolean;
  simulateDisposeFailure?: boolean;
  fallbackOverride?: FallbackHelperTestOverride;
}

export interface TaskkillHelperTestOverride {
  executable: string;
  args: string[];
  timeoutMs?: number;
  simulateHelperKillFailure?: boolean;
  simulateSecondaryHelperKillFailure?: boolean;
  simulateInitialKillWaitTimeout?: boolean;
  helperPreKillDelayMs?: number;
  initialHelperKillWaitMs?: number;
  secondaryHelperTimeoutMs?: number;
  simulateHelperDisposeFailure?: boolean;
  secondaryOverride?: SecondaryHelperTestOverride;
}

export interface JobRunnerTestOptions {
  failMode?: JobRunnerTestFailMode;
  taskkillOverride?: TaskkillHelperTestOverride;
  pidLogPath?: string;
  simulateParentObserverFailure?: boolean;
  simulateHelperObserverFailure?: boolean;
}

function quoteWinArg(arg: string): string {
  if (arg.length > 0 && !/[\s"\\]/.test(arg)) return arg;
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

export function executeBoundedValidationProfileInternal(
  registry: ValidationProfileRegistry,
  profileId: string,
  testOptions?: JobRunnerTestOptions,
): JobRunResult {
  const manifest = registry.resolveAndVerify(profileId);
  const sanitizedEnv: Record<string, string> = {};
  for (const key of manifest.envAllowlist) {
    const val = process.env[key];
    if (val !== undefined) sanitizedEnv[key] = val;
  }

  const psScript = `
    $code = @'
    using System;
    using System.ComponentModel;
    using System.Diagnostics;
    using System.Runtime.InteropServices;
    public static class GovJobRunner {
      [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
      public static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);
      [DllImport("kernel32.dll", SetLastError = true)]
      public static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo, uint cbJobObjectInfoLength);
      [DllImport("kernel32.dll", SetLastError = true)]
      public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
      [DllImport("kernel32.dll", SetLastError = true)]
      public static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);
      [DllImport("kernel32.dll", SetLastError = true)]
      public static extern bool CloseHandle(IntPtr hObject);
      [DllImport("kernel32.dll", SetLastError = true)]
      public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);
      [DllImport("kernel32.dll", SetLastError = true)]
      public static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

      public struct ForceTerminateResult {
        public bool Opened;
        public int OpenError;
        public bool Terminated;
        public int TerminateError;
        public bool HandleClosed;
        public int CloseError;
      }

      public static ForceTerminateResult ForceTerminatePidDetailed(int pid, bool simOpenFail, bool simTerminateFail, bool simCloseHandleFail) {
        var r = new ForceTerminateResult();
        if (pid <= 0) return r;
        if (simOpenFail) {
          r.OpenError = 5;
          return r;
        }
        IntPtr h = OpenProcess(0x0001, false, pid); // PROCESS_TERMINATE
        if (h == IntPtr.Zero) {
          r.OpenError = Marshal.GetLastWin32Error();
          return r;
        }
        r.Opened = true;
        try {
          if (simTerminateFail) {
            r.Terminated = false;
            r.TerminateError = 5;
          } else {
            r.Terminated = TerminateProcess(h, 1);
            if (!r.Terminated) {
              r.TerminateError = Marshal.GetLastWin32Error();
            }
          }
        } finally {
          bool realClosed = CloseHandle(h);
          if (simCloseHandleFail) {
            r.HandleClosed = false;
            r.CloseError = 6;
          } else {
            r.HandleClosed = realClosed;
            if (!r.HandleClosed) {
              r.CloseError = Marshal.GetLastWin32Error();
            }
          }
        }
        return r;
      }

      public static ForceTerminateResult ForceTerminatePidDetailed(int pid) {
        return ForceTerminatePidDetailed(pid, false, false, false);
      }

      public static bool ForceTerminatePid(int pid) {
        var r = ForceTerminatePidDetailed(pid);
        return r.Opened && r.Terminated && r.HandleClosed;
      }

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
        public ulong ReadOperationCount; public ulong WriteOperationCount; public ulong OtherOperationCount;
        public ulong ReadTransferCount; public ulong WriteTransferCount; public ulong OtherTransferCount;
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
      public static IntPtr CreateKillOnCloseJob(bool simulateSetInfoFailure) {
        IntPtr h = CreateJobObject(IntPtr.Zero, null);
        if (h == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = 0x00002000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        if (simulateSetInfoFailure || !SetInformationJobObject(h, 9, ref info, (uint)size)) {
          int err = simulateSetInfoFailure ? 5 : Marshal.GetLastWin32Error();
          bool closed = CloseHandle(h);
          throw new InvalidOperationException("JOB_OBJECT_SET_INFO_FAILED: err=" + err + " HANDLE_CLOSED=" + closed);
        }
        return h;
      }
    }
'@
    Add-Type -TypeDefinition $code -Language CSharp

    function Record-TestPid {
      param([string]$LogPath, [string]$Kind, [int]$PidVal, [bool]$SimulateFailure)
      if ($SimulateFailure) {
        return "PID_OBSERVER_FAILED(kind=$Kind, pid=$PidVal, error=SIMULATED_PID_OBSERVER_FAILURE)"
      }
      if ([string]::IsNullOrEmpty($LogPath)) { return $null }
      try {
        $line = '{"kind":"' + $Kind + '","pid":' + $PidVal + '}' + [Environment]::NewLine
        [System.IO.File]::AppendAllText($LogPath, $line)
        return $null
      } catch {
        return "PID_OBSERVER_FAILED(kind=$Kind, pid=$PidVal, error=$($_.Exception.Message))"
      }
    }

    function Test-OsPidAlive {
      param([int]$PidVal)
      if ($PidVal -le 0) { return $false }
      $p = $null
      try {
        $p = [System.Diagnostics.Process]::GetProcessById($PidVal)
        return (-not $p.HasExited)
      } catch [System.ArgumentException] {
        return $false
      } catch {
        return $true
      } finally {
        if ($null -ne $p) {
          try { $p.Dispose() } catch {}
        }
      }
    }

    function Invoke-FallbackTreeKill {
      param([int]$SecondaryPid, [int]$FallbackTimeoutMs, [bool]$SimFallbackFail, $FallbackOverride, [string]$PidLogPath)
      $fbRes = @{
        ok = $false
        fallbackPid = $null
        fallbackExited = $false
        fallbackHandleCleanupConfirmed = $true
        fallbackCleanupConfirmed = $false
        fallbackOutcome = 'FALLBACK_NOT_STARTED'
        exitCode = $null
        timedOut = $false
        error = $null
        cleanupError = $null
        observerError = $null
      }
      if ($SimFallbackFail) {
        $fbRes.error = 'SIMULATED_SECONDARY_FALLBACK_KILL_FAILURE'
        return $fbRes
      }

      $fbTimeoutMs = $FallbackTimeoutMs
      $fbInitWaitMs = 1500
      $fbPreKillDelayMs = 0
      $simFbKillFail = $false
      $simFbInitWaitTimeout = $false
      $simFbForceTermFail = $false
      $simWin32OpenFail = $false
      $simWin32TermFail = $false
      $simWin32CloseFail = $false
      $simFbDisposeFail = $false
      $simFbObsFail = $false

      $fbProc = $null
      try {
        $fbPsi = New-Object System.Diagnostics.ProcessStartInfo
        if ($null -ne $FallbackOverride) {
          $fbPsi.FileName = [string]$FallbackOverride.executable
          $fbPsi.Arguments = [string]$FallbackOverride.argumentsLine
          if ($null -ne $FallbackOverride.timeoutMs) { $fbTimeoutMs = [int]$FallbackOverride.timeoutMs }
          if ($null -ne $FallbackOverride.initialKillWaitMs) { $fbInitWaitMs = [int]$FallbackOverride.initialKillWaitMs }
          if ($null -ne $FallbackOverride.preKillDelayMs) { $fbPreKillDelayMs = [int]$FallbackOverride.preKillDelayMs }
          $simFbKillFail = [bool]$FallbackOverride.simulateKillFailure
          $simFbInitWaitTimeout = [bool]$FallbackOverride.simulateInitialWaitTimeout
          $simFbForceTermFail = [bool]$FallbackOverride.simulateForceTerminateFailure
          $simWin32OpenFail = [bool]$FallbackOverride.simulateWin32OpenProcessFailure
          $simWin32TermFail = [bool]$FallbackOverride.simulateWin32TerminateProcessFailure
          $simWin32CloseFail = [bool]$FallbackOverride.simulateWin32CloseHandleFailure
          $simFbDisposeFail = [bool]$FallbackOverride.simulateDisposeFailure
          $simFbObsFail = [bool]$FallbackOverride.simulateObserverFailure
        } else {
          $fbPsi.FileName = 'taskkill.exe'
          $fbPsi.Arguments = "/PID $SecondaryPid /T /F"
        }
        $fbPsi.UseShellExecute = $false
        $fbPsi.RedirectStandardInput = $true
        $fbPsi.RedirectStandardOutput = $false
        $fbPsi.RedirectStandardError = $false
        $fbPsi.CreateNoWindow = $true

        $fbProc = [System.Diagnostics.Process]::Start($fbPsi)
        if ($null -eq $fbProc) {
          $fbRes.error = "SECONDARY_FALLBACK_TASKKILL_START_FAILED(secondaryPid=$SecondaryPid)"
        } else {
          try { $fbProc.StandardInput.Close() } catch {}
          $fbRes.fallbackPid = $fbProc.Id
          $fbRes.observerError = Record-TestPid -LogPath $PidLogPath -Kind 'fallback_helper' -PidVal $fbProc.Id -SimulateFailure $simFbObsFail

          $fbExited = $fbProc.WaitForExit($fbTimeoutMs)
          if ($fbExited) {
            $fbRes.exitCode = $fbProc.ExitCode
            $fbHasExited = [bool]$fbProc.HasExited
            $fbOsAlive = Test-OsPidAlive -PidVal $fbRes.fallbackPid
            if ($fbHasExited -and (-not $fbOsAlive)) {
              $fbRes.fallbackExited = $true
              if ($fbRes.exitCode -eq 0) {
                $fbRes.ok = $true
                $fbRes.fallbackOutcome = 'FALLBACK_COMPLETED'
              } else {
                $fbRes.fallbackOutcome = 'FALLBACK_EXITED_NONZERO'
                $fbRes.error = "SECONDARY_FALLBACK_TASKKILL_EXIT_$($fbRes.exitCode)(fallbackPid=$($fbRes.fallbackPid))"
              }
            } else {
              $fbRes.fallbackExited = $false
              $fbRes.fallbackOutcome = if ($fbOsAlive) { 'FALLBACK_STILL_ALIVE' } else { 'FALLBACK_TERMINATION_UNCONFIRMED' }
              $fbRes.error = "SECONDARY_FALLBACK_EXIT_UNCONFIRMED(fallbackPid=$($fbRes.fallbackPid), hasExited=$fbHasExited, osAlive=$fbOsAlive)"
            }
          } else {
            $fbRes.timedOut = $true
            $fbRes.error = "SECONDARY_FALLBACK_TASKKILL_TIMED_OUT($($fbTimeoutMs)ms, fallbackPid=$($fbRes.fallbackPid), secondaryPid=$SecondaryPid)"
            if ($fbPreKillDelayMs -gt 0) {
              Start-Sleep -Milliseconds $fbPreKillDelayMs
            }

            $fbAlreadyExited = $false
            try { $fbAlreadyExited = [bool]$fbProc.HasExited } catch { $fbAlreadyExited = $false }
            if ($fbAlreadyExited -and (-not (Test-OsPidAlive -PidVal $fbRes.fallbackPid))) {
              $fbRes.fallbackExited = $true
              $fbRes.fallbackOutcome = 'FALLBACK_EXITED_DURING_TERMINATION_RACE'
            } else {
              # Stage 1: Initial bounded kill of fallback taskkill process
              $fbStage1Done = $false
              $fbInitErr = $null
              if ($simFbKillFail) {
                $fbInitErr = 'SIMULATED_FALLBACK_INITIAL_KILL_FAILURE'
              } elseif ($simFbInitWaitTimeout) {
                $fbInitErr = "FALLBACK_INITIAL_KILL_WAIT_TIMED_OUT($($fbInitWaitMs)ms)"
              } else {
                try {
                  if (-not $fbProc.HasExited) { $fbProc.Kill() }
                  $fbWait1 = $fbProc.WaitForExit($fbInitWaitMs)
                  $fbExited1 = [bool]$fbProc.HasExited
                  $fbAlive1 = Test-OsPidAlive -PidVal $fbRes.fallbackPid
                  if ($fbWait1 -and $fbExited1 -and (-not $fbAlive1)) {
                    $fbStage1Done = $true
                  } else {
                    $fbInitErr = "FALLBACK_INITIAL_KILL_UNCONFIRMED(waitOk=$fbWait1, hasExited=$fbExited1, osAlive=$fbAlive1)"
                  }
                } catch {
                  $fbCatchExited = $false
                  try { $fbCatchExited = [bool]$fbProc.HasExited } catch { $fbCatchExited = $false }
                  if ($fbCatchExited -and (-not (Test-OsPidAlive -PidVal $fbRes.fallbackPid))) {
                    $fbRes.fallbackExited = $true
                    $fbRes.fallbackOutcome = 'FALLBACK_EXITED_DURING_TERMINATION_RACE'
                    $fbStage1Done = $true
                  } else {
                    $fbInitErr = "FALLBACK_INITIAL_KILL_ERROR($($_.Exception.Message))"
                  }
                }
              }

              if ($fbStage1Done -and $fbRes.fallbackOutcome -ne 'FALLBACK_EXITED_DURING_TERMINATION_RACE') {
                $fbRes.fallbackExited = $true
                $fbRes.fallbackOutcome = 'FALLBACK_TERMINATED_INITIAL'
              } elseif (-not $fbStage1Done) {
                # Stage 2: Non-spawning Win32 ForceTerminatePidDetailed + independent OS PID verification
                $fbForceErr = $null
                $nativeHandleClosed = $true
                if ($simFbForceTermFail) {
                  $fbForceErr = 'SIMULATED_FALLBACK_FORCE_TERMINATE_FAILURE'
                } else {
                  $ft = [GovJobRunner]::ForceTerminatePidDetailed($fbRes.fallbackPid, $simWin32OpenFail, $simWin32TermFail, $simWin32CloseFail)
                  if (-not $ft.Opened) {
                    $fbForceErr = "WIN32_OPEN_PROCESS_FAILED(err=$($ft.OpenError))"
                  } else {
                    if (-not $ft.Terminated) {
                      $fbForceErr = "WIN32_TERMINATE_PROCESS_FAILED(err=$($ft.TerminateError))"
                    }
                    if (-not $ft.HandleClosed) {
                      $nativeHandleClosed = $false
                      $fbRes.fallbackHandleCleanupConfirmed = $false
                      $hcErr = "WIN32_CLOSE_HANDLE_FAILED(err=$($ft.CloseError))"
                      if ($fbForceErr) { $fbForceErr = "$fbForceErr; $hcErr" } else { $fbForceErr = $hcErr }
                    }
                  }
                }

                try { [void]$fbProc.WaitForExit(1500) } catch {}
                $fbExited2 = $false
                try { $fbExited2 = [bool]$fbProc.HasExited } catch { $fbExited2 = $false }
                $fbAlive2 = Test-OsPidAlive -PidVal $fbRes.fallbackPid

                $fbCleanParts = @()
                if ($fbInitErr) { $fbCleanParts += $fbInitErr }
                if ($fbForceErr) { $fbCleanParts += $fbForceErr }
                $fbRes.cleanupError = ($fbCleanParts -join '; ')

                if ($fbExited2 -and (-not $fbAlive2)) {
                  $fbRes.fallbackExited = $true
                  if ($nativeHandleClosed) {
                    $fbRes.fallbackOutcome = 'FALLBACK_TERMINATED_WIN32'
                  } else {
                    $fbRes.fallbackOutcome = 'FALLBACK_TERMINATED_WIN32_HANDLE_CLEANUP_FAILED'
                  }
                } elseif ($fbAlive2) {
                  $fbRes.fallbackExited = $false
                  $fbRes.fallbackOutcome = 'FALLBACK_STILL_ALIVE'
                } else {
                  $fbRes.fallbackExited = $false
                  $fbRes.fallbackOutcome = 'FALLBACK_TERMINATION_UNCONFIRMED'
                }
              }
            }
          }
        }
      } catch {
        $fbExc = "SECONDARY_FALLBACK_TASKKILL_EXCEPTION($($_.Exception.Message))"
        if ($null -ne $fbProc -and $null -ne $fbRes.fallbackPid) {
          try {
            if (-not $fbProc.HasExited) {
              $fbProc.Kill()
              [void]$fbProc.WaitForExit(1000)
            }
            $fbCatchExitedNow = [bool]$fbProc.HasExited
            $fbCatchAliveNow = Test-OsPidAlive -PidVal $fbRes.fallbackPid
            if ($fbCatchExitedNow -and (-not $fbCatchAliveNow)) {
              $fbRes.fallbackExited = $true
              $fbRes.fallbackOutcome = 'FALLBACK_TERMINATED_INITIAL'
            } else {
              $fbRes.fallbackExited = $false
              $fbRes.fallbackOutcome = if ($fbCatchAliveNow) { 'FALLBACK_STILL_ALIVE' } else { 'FALLBACK_TERMINATION_UNCONFIRMED' }
            }
          } catch {
            $fbRes.fallbackExited = $false
            $fbRes.fallbackOutcome = 'FALLBACK_TERMINATION_UNCONFIRMED'
            $fbExc = "$fbExc; FALLBACK_CATCH_KILL_ERROR($($_.Exception.Message))"
          }
        }
        if ($fbRes.error) { $fbRes.error = "$($fbRes.error); $fbExc" } else { $fbRes.error = $fbExc }
      } finally {
        if ($null -ne $fbProc) {
          try {
            $fbProc.Dispose()
            if ($simFbDisposeFail) {
              throw 'SIMULATED_FALLBACK_DISPOSE_FAILURE'
            }
          } catch {
            $fbRes.ok = $false
            $fbRes.fallbackHandleCleanupConfirmed = $false
            $fbDispErr = "FALLBACK_DISPOSE_FAILED($($_.Exception.Message))"
            if ($fbRes.cleanupError) { $fbRes.cleanupError = "$($fbRes.cleanupError); $fbDispErr" } else { $fbRes.cleanupError = $fbDispErr }
            if ($fbRes.fallbackOutcome -eq 'FALLBACK_COMPLETED') {
              $fbRes.fallbackOutcome = 'FALLBACK_DISPOSE_FAILED'
            }
          }
        }
        $badFbOutcomes = @('FALLBACK_DISPOSE_FAILED', 'FALLBACK_TERMINATED_WIN32_HANDLE_CLEANUP_FAILED', 'FALLBACK_STILL_ALIVE', 'FALLBACK_TERMINATION_UNCONFIRMED', 'FALLBACK_NOT_STARTED')
        $fbRes.fallbackCleanupConfirmed = ([bool]$fbRes.fallbackExited -and [bool]$fbRes.fallbackHandleCleanupConfirmed -and ($badFbOutcomes -notcontains $fbRes.fallbackOutcome))
      }
      return $fbRes
    }

    function Invoke-SecondaryHelperTreeKill {
      param([int]$HelperPid, [int]$SecondaryTimeoutMs, [bool]$SimSecondaryFail, $SecondaryOverride, [string]$PidLogPath)
      $secRes = @{
        ok = $false
        secondaryPid = $null
        secondaryExited = $false
        secondaryOutcome = 'SECONDARY_NOT_STARTED'
        exitCode = $null
        timedOut = $false
        error = $null
        cleanupError = $null
        observerError = $null
        fallbackPid = $null
        fallbackExited = $null
        fallbackHandleCleanupConfirmed = $null
        fallbackCleanupConfirmed = $null
        fallbackOutcome = 'FALLBACK_NOT_STARTED'
        fallbackError = $null
        fallbackCleanupError = $null
      }
      if ($SimSecondaryFail) {
        $secRes.error = "SIMULATED_SECONDARY_HELPER_KILL_FAILURE(helperPid=$HelperPid)"
        return $secRes
      }

      $secTimeoutMs = $SecondaryTimeoutMs
      $secInitWaitMs = 1500
      $secFallbackTimeoutMs = 1500
      $secPreKillDelayMs = 0
      $simSecKillFail = $false
      $simSecInitWaitTimeout = $false
      $simSecFallbackFail = $false
      $simSecDisposeFail = $false
      $fbOverride = $null

      $secProc = $null
      try {
        $secPsi = New-Object System.Diagnostics.ProcessStartInfo
        if ($null -ne $SecondaryOverride) {
          $secPsi.FileName = [string]$SecondaryOverride.executable
          $secPsi.Arguments = [string]$SecondaryOverride.argumentsLine
          if ($null -ne $SecondaryOverride.timeoutMs) { $secTimeoutMs = [int]$SecondaryOverride.timeoutMs }
          if ($null -ne $SecondaryOverride.initialKillWaitMs) { $secInitWaitMs = [int]$SecondaryOverride.initialKillWaitMs }
          if ($null -ne $SecondaryOverride.fallbackTimeoutMs) { $secFallbackTimeoutMs = [int]$SecondaryOverride.fallbackTimeoutMs }
          if ($null -ne $SecondaryOverride.preKillDelayMs) { $secPreKillDelayMs = [int]$SecondaryOverride.preKillDelayMs }
          $simSecKillFail = [bool]$SecondaryOverride.simulateKillFailure
          $simSecInitWaitTimeout = [bool]$SecondaryOverride.simulateInitialWaitTimeout
          $simSecFallbackFail = [bool]$SecondaryOverride.simulateFallbackKillFailure
          $simSecDisposeFail = [bool]$SecondaryOverride.simulateDisposeFailure
          $fbOverride = $SecondaryOverride.fallbackOverride
        } else {
          $secPsi.FileName = 'taskkill.exe'
          $secPsi.Arguments = "/PID $HelperPid /T /F"
        }
        $secPsi.UseShellExecute = $false
        $secPsi.RedirectStandardInput = $true
        $secPsi.RedirectStandardOutput = $false
        $secPsi.RedirectStandardError = $false
        $secPsi.CreateNoWindow = $true

        $secProc = [System.Diagnostics.Process]::Start($secPsi)
        if ($null -eq $secProc) {
          $secRes.error = "SECONDARY_TASKKILL_START_FAILED(helperPid=$HelperPid)"
        } else {
          try { $secProc.StandardInput.Close() } catch {}
          $secRes.secondaryPid = $secProc.Id
          $secRes.observerError = Record-TestPid -LogPath $PidLogPath -Kind 'secondary_helper' -PidVal $secProc.Id -SimulateFailure $false

          $secExited = $secProc.WaitForExit($secTimeoutMs)
          if ($secExited) {
            $secRes.exitCode = $secProc.ExitCode
            $hasExitedNow = [bool]$secProc.HasExited
            $osAliveNow = Test-OsPidAlive -PidVal $secRes.secondaryPid
            if ($hasExitedNow -and (-not $osAliveNow)) {
              $secRes.secondaryExited = $true
              if ($secRes.exitCode -eq 0) {
                $secRes.ok = $true
                $secRes.secondaryOutcome = 'SECONDARY_COMPLETED'
              } else {
                $secRes.secondaryOutcome = 'SECONDARY_EXITED_NONZERO'
                $secRes.error = "SECONDARY_TASKKILL_EXIT_$($secRes.exitCode)(secondaryPid=$($secRes.secondaryPid), helperPid=$HelperPid)"
              }
            } else {
              $secRes.secondaryExited = $false
              $secRes.secondaryOutcome = if ($osAliveNow) { 'SECONDARY_STILL_ALIVE' } else { 'SECONDARY_TERMINATION_UNCONFIRMED' }
              $secRes.error = "SECONDARY_TASKKILL_EXIT_UNCONFIRMED(secondaryPid=$($secRes.secondaryPid), hasExited=$hasExitedNow, osAlive=$osAliveNow)"
            }
          } else {
            $secRes.timedOut = $true
            $secRes.error = "SECONDARY_TASKKILL_TIMED_OUT($($secTimeoutMs)ms, secondaryPid=$($secRes.secondaryPid), helperPid=$HelperPid)"
            if ($secPreKillDelayMs -gt 0) {
              Start-Sleep -Milliseconds $secPreKillDelayMs
            }

            $secAlreadyExited = $false
            try { $secAlreadyExited = [bool]$secProc.HasExited } catch { $secAlreadyExited = $false }
            if ($secAlreadyExited -and (-not (Test-OsPidAlive -PidVal $secRes.secondaryPid))) {
              $secRes.secondaryExited = $true
              $secRes.secondaryOutcome = 'SECONDARY_EXITED_DURING_TERMINATION_RACE'
            } else {
              # Stage 1: Initial bounded termination of secondary process
              $secStage1Done = $false
              $secInitErr = $null
              if ($simSecKillFail) {
                $secInitErr = 'SIMULATED_SECONDARY_INITIAL_KILL_FAILURE'
              } elseif ($simSecInitWaitTimeout) {
                $secInitErr = "SECONDARY_INITIAL_KILL_WAIT_TIMED_OUT($($secInitWaitMs)ms)"
              } else {
                try {
                  if (-not $secProc.HasExited) { $secProc.Kill() }
                  $secWait1 = $secProc.WaitForExit($secInitWaitMs)
                  $secExited1 = [bool]$secProc.HasExited
                  $secAlive1 = Test-OsPidAlive -PidVal $secRes.secondaryPid
                  if ($secWait1 -and $secExited1 -and (-not $secAlive1)) {
                    $secStage1Done = $true
                  } else {
                    $secInitErr = "SECONDARY_INITIAL_KILL_UNCONFIRMED(waitOk=$secWait1, hasExited=$secExited1, osAlive=$secAlive1)"
                  }
                } catch {
                  $secCatchExited = $false
                  try { $secCatchExited = [bool]$secProc.HasExited } catch { $secCatchExited = $false }
                  if ($secCatchExited -and (-not (Test-OsPidAlive -PidVal $secRes.secondaryPid))) {
                    $secRes.secondaryExited = $true
                    $secRes.secondaryOutcome = 'SECONDARY_EXITED_DURING_TERMINATION_RACE'
                    $secStage1Done = $true
                  } else {
                    $secInitErr = "SECONDARY_INITIAL_KILL_ERROR($($_.Exception.Message))"
                  }
                }
              }

              if ($secStage1Done -and $secRes.secondaryOutcome -ne 'SECONDARY_EXITED_DURING_TERMINATION_RACE') {
                $secRes.secondaryExited = $true
                $secRes.secondaryOutcome = 'SECONDARY_TERMINATED_INITIAL'
              } elseif (-not $secStage1Done) {
                # Stage 2: Bounded fallback process-tree kill for secondary process with independent lifecycle verification
                $fbRes = Invoke-FallbackTreeKill -SecondaryPid $secRes.secondaryPid -FallbackTimeoutMs $secFallbackTimeoutMs -SimFallbackFail $simSecFallbackFail -FallbackOverride $fbOverride -PidLogPath $PidLogPath
                $secRes.fallbackPid = $fbRes.fallbackPid
                $secRes.fallbackExited = $fbRes.fallbackExited
                $secRes.fallbackHandleCleanupConfirmed = $fbRes.fallbackHandleCleanupConfirmed
                $secRes.fallbackCleanupConfirmed = $fbRes.fallbackCleanupConfirmed
                $secRes.fallbackOutcome = $fbRes.fallbackOutcome
                $secRes.fallbackError = $fbRes.error
                $secRes.fallbackCleanupError = $fbRes.cleanupError
                if ($fbRes.observerError) {
                  if ($secRes.observerError) { $secRes.observerError = "$($secRes.observerError) | $($fbRes.observerError)" } else { $secRes.observerError = $fbRes.observerError }
                }

                try { [void]$secProc.WaitForExit(1500) } catch {}
                $secExited2 = $false
                try { $secExited2 = [bool]$secProc.HasExited } catch { $secExited2 = $false }
                $secAlive2 = Test-OsPidAlive -PidVal $secRes.secondaryPid

                $cleanParts = @()
                if ($secInitErr) { $cleanParts += $secInitErr }
                if ($fbRes.error) { $cleanParts += $fbRes.error }
                if ($fbRes.cleanupError) { $cleanParts += $fbRes.cleanupError }
                $secRes.cleanupError = ($cleanParts -join '; ')

                $fallbackConfirmed = [bool]$fbRes.fallbackCleanupConfirmed

                if ($secExited2 -and (-not $secAlive2)) {
                  $secRes.secondaryExited = $true
                  if ($fallbackConfirmed) {
                    $secRes.secondaryOutcome = 'SECONDARY_TERMINATED_FALLBACK'
                  } else {
                    $secRes.secondaryOutcome = 'SECONDARY_EXITED_BUT_FALLBACK_UNCONFIRMED'
                  }
                } elseif ($secAlive2) {
                  $secRes.secondaryExited = $false
                  $secRes.secondaryOutcome = 'SECONDARY_STILL_ALIVE'
                } else {
                  $secRes.secondaryExited = $false
                  $secRes.secondaryOutcome = 'SECONDARY_TERMINATION_UNCONFIRMED'
                }
              }
            }
          }
        }
      } catch {
        $secExc = "SECONDARY_TASKKILL_EXCEPTION(helperPid=$HelperPid, $($_.Exception.Message))"
        if ($null -ne $secProc -and $null -ne $secRes.secondaryPid) {
          try {
            if (-not $secProc.HasExited) {
              $secProc.Kill()
              [void]$secProc.WaitForExit(1000)
            }
            $secCatchExitedNow = [bool]$secProc.HasExited
            $secCatchAliveNow = Test-OsPidAlive -PidVal $secRes.secondaryPid
            if ($secCatchExitedNow -and (-not $secCatchAliveNow)) {
              $secRes.secondaryExited = $true
              $secRes.secondaryOutcome = 'SECONDARY_TERMINATED_INITIAL'
            } else {
              $secRes.secondaryExited = $false
              $secRes.secondaryOutcome = if ($secCatchAliveNow) { 'SECONDARY_STILL_ALIVE' } else { 'SECONDARY_TERMINATION_UNCONFIRMED' }
            }
          } catch {
            $secRes.secondaryExited = $false
            $secRes.secondaryOutcome = 'SECONDARY_TERMINATION_UNCONFIRMED'
            $secExc = "$secExc; SECONDARY_CATCH_KILL_ERROR($($_.Exception.Message))"
          }
        }
        if ($secRes.error) { $secRes.error = "$($secRes.error); $secExc" } else { $secRes.error = $secExc }
      } finally {
        if ($null -ne $secProc) {
          try {
            $secProc.Dispose()
            if ($simSecDisposeFail) {
              throw 'SIMULATED_SECONDARY_DISPOSE_FAILURE'
            }
          } catch {
            $secRes.ok = $false
            $dErr = "SECONDARY_DISPOSE_FAILED($($_.Exception.Message))"
            if ($secRes.cleanupError) { $secRes.cleanupError = "$($secRes.cleanupError); $dErr" } else { $secRes.cleanupError = $dErr }
            if ($secRes.secondaryOutcome -eq 'SECONDARY_COMPLETED') {
              $secRes.secondaryOutcome = 'SECONDARY_DISPOSE_FAILED'
            }
          }
        }
      }
      return $secRes
    }

    function Terminate-HelperBounded {
      param(
        $TkProc,
        [int]$HelperPid,
        [int]$InitialWaitMs,
        [int]$SecondaryTimeoutMs,
        [int]$PreKillDelayMs,
        [bool]$SimInitialKillFail,
        [bool]$SimInitialWaitTimeout,
        [bool]$SimSecondaryFail,
        $SecondaryOverride,
        [string]$PidLogPath
      )
      if ($PreKillDelayMs -gt 0) {
        Start-Sleep -Milliseconds $PreKillDelayMs
      }

      $alreadyExited = $false
      try { $alreadyExited = [bool]$TkProc.HasExited } catch { $alreadyExited = $false }
      if ($alreadyExited -and (-not (Test-OsPidAlive -PidVal $HelperPid))) {
        return @{
          helperExited = $true
          outcome = 'HELPER_EXITED_DURING_TERMINATION_RACE'
          initialError = $null
          secondaryError = $null
          secondaryPid = $null
          secondaryExited = $null
          secondaryOutcome = 'SECONDARY_NOT_STARTED'
          secondaryCleanupError = $null
          secondaryObserverError = $null
          fallbackPid = $null
          fallbackExited = $null
          fallbackOutcome = 'FALLBACK_NOT_STARTED'
          fallbackError = $null
          fallbackCleanupError = $null
        }
      }

      # Stage 1: Initial bounded process kill
      $initialErr = $null
      $stage1Done = $false
      if ($SimInitialKillFail) {
        $initialErr = 'SIMULATED_INITIAL_HELPER_KILL_FAILURE'
      } elseif ($SimInitialWaitTimeout) {
        $initialErr = "INITIAL_HELPER_KILL_WAIT_TIMED_OUT($($InitialWaitMs)ms)"
      } else {
        try {
          if (-not $TkProc.HasExited) { $TkProc.Kill() }
          $waitOk = $TkProc.WaitForExit($InitialWaitMs)
          $exitedAfter1 = [bool]$TkProc.HasExited
          $aliveAfter1 = Test-OsPidAlive -PidVal $HelperPid
          if ($waitOk -and $exitedAfter1 -and (-not $aliveAfter1)) {
            $stage1Done = $true
          } else {
            $initialErr = "INITIAL_HELPER_KILL_UNCONFIRMED(waitOk=$waitOk, hasExited=$exitedAfter1, osAlive=$aliveAfter1)"
          }
        } catch {
          $exitedCatch = $false
          try { $exitedCatch = [bool]$TkProc.HasExited } catch { $exitedCatch = $false }
          if ($exitedCatch -and (-not (Test-OsPidAlive -PidVal $HelperPid))) {
            return @{
              helperExited = $true
              outcome = 'HELPER_EXITED_DURING_TERMINATION_RACE'
              initialError = $null
              secondaryError = $null
              secondaryPid = $null
              secondaryExited = $null
              secondaryOutcome = 'SECONDARY_NOT_STARTED'
              secondaryCleanupError = $null
              secondaryObserverError = $null
              fallbackPid = $null
              fallbackExited = $null
              fallbackOutcome = 'FALLBACK_NOT_STARTED'
              fallbackError = $null
              fallbackCleanupError = $null
            }
          }
          $initialErr = "INITIAL_HELPER_KILL_ERROR($($_.Exception.Message))"
        }
      }

      if ($stage1Done) {
        return @{
          helperExited = $true
          outcome = 'HELPER_TERMINATED_INITIAL'
          initialError = $null
          secondaryError = $null
          secondaryPid = $null
          secondaryExited = $null
          secondaryOutcome = 'SECONDARY_NOT_STARTED'
          secondaryCleanupError = $null
          secondaryObserverError = $null
          fallbackPid = $null
          fallbackExited = $null
          fallbackOutcome = 'FALLBACK_NOT_STARTED'
          fallbackError = $null
          fallbackCleanupError = $null
        }
      }

      # Stage 2: Secondary bounded process-tree termination via fixed taskkill.exe
      $sec = Invoke-SecondaryHelperTreeKill -HelperPid $HelperPid -SecondaryTimeoutMs $SecondaryTimeoutMs -SimSecondaryFail $SimSecondaryFail -SecondaryOverride $SecondaryOverride -PidLogPath $PidLogPath
      try { [void]$TkProc.WaitForExit(1500) } catch {}
      $exitedNow = $false
      try { $exitedNow = [bool]$TkProc.HasExited } catch { $exitedNow = $false }
      $stillAlive = Test-OsPidAlive -PidVal $HelperPid

      $primaryConfirmed = ($exitedNow -and (-not $stillAlive))
      $badSecOutcomes = @('SECONDARY_DISPOSE_FAILED', 'SECONDARY_STILL_ALIVE', 'SECONDARY_TERMINATION_UNCONFIRMED', 'SECONDARY_EXITED_BUT_FALLBACK_UNCONFIRMED', 'SECONDARY_NOT_STARTED')
      $secondaryConfirmed = ([bool]$sec.secondaryExited -and ($badSecOutcomes -notcontains $sec.secondaryOutcome))

      $combinedOutcome = 'HELPER_CLEANUP_UNCONFIRMED'
      if ($primaryConfirmed -and $secondaryConfirmed) {
        $combinedOutcome = 'HELPER_CLEANUP_SECONDARY_CONFIRMED'
      } elseif ($primaryConfirmed -and (-not $secondaryConfirmed)) {
        $combinedOutcome = 'HELPER_EXITED_BUT_SECONDARY_UNCONFIRMED'
      }

      $secErrOut = if ($sec.error) { $sec.error } elseif (-not $primaryConfirmed) { "SECONDARY_WAIT_EXITED=$exitedNow, OS_ALIVE=$stillAlive" } else { $null }
      return @{
        helperExited = $primaryConfirmed
        outcome = $combinedOutcome
        initialError = $initialErr
        secondaryError = $secErrOut
        secondaryPid = $sec.secondaryPid
        secondaryExited = $sec.secondaryExited
        secondaryOutcome = $sec.secondaryOutcome
        secondaryCleanupError = $sec.cleanupError
        secondaryObserverError = $sec.observerError
        fallbackPid = $sec.fallbackPid
        fallbackExited = $sec.fallbackExited
        fallbackHandleCleanupConfirmed = $sec.fallbackHandleCleanupConfirmed
        fallbackCleanupConfirmed = $sec.fallbackCleanupConfirmed
        fallbackOutcome = $sec.fallbackOutcome
        fallbackError = $sec.fallbackError
        fallbackCleanupError = $sec.fallbackCleanupError
      }
    }

    function Invoke-BoundedTreeKillHelper {
      param([int]$TargetPid, $Override, [string]$PidLogPath, [bool]$SimHelperObsFail)
      $result = @{
        ok = $false
        helperPid = $null
        helperExited = $false
        timedOut = $false
        exitCode = $null
        error = $null
        observerError = $null
      }
      $tkProc = $null
      $tkOutTask = $null
      $tkErrTask = $null
      $timeoutMs = 3000
      $initialWaitMs = 1500
      $secondaryTimeoutMs = 1500
      $preKillDelayMs = 0
      $simKillFail = $false
      $simInitialWaitTimeout = $false
      $simSecondaryFail = $false
      $simDisposeFail = $false
      $secOverride = $null

      try {
        $tk = New-Object System.Diagnostics.ProcessStartInfo
        if ($null -ne $Override) {
          $tk.FileName = [string]$Override.executable
          $tk.Arguments = [string]$Override.argumentsLine
          if ($null -ne $Override.timeoutMs) { $timeoutMs = [int]$Override.timeoutMs }
          if ($null -ne $Override.initialHelperKillWaitMs) { $initialWaitMs = [int]$Override.initialHelperKillWaitMs }
          if ($null -ne $Override.secondaryHelperTimeoutMs) { $secondaryTimeoutMs = [int]$Override.secondaryHelperTimeoutMs }
          if ($null -ne $Override.helperPreKillDelayMs) { $preKillDelayMs = [int]$Override.helperPreKillDelayMs }
          $simKillFail = [bool]$Override.simulateHelperKillFailure
          $simInitialWaitTimeout = [bool]$Override.simulateInitialKillWaitTimeout
          $simSecondaryFail = [bool]$Override.simulateSecondaryHelperKillFailure
          $simDisposeFail = [bool]$Override.simulateHelperDisposeFailure
          $secOverride = $Override.secondaryOverride
        } else {
          $tk.FileName = 'taskkill.exe'
          $tk.Arguments = "/PID $TargetPid /T /F"
        }
        $tk.UseShellExecute = $false
        $tk.RedirectStandardInput = $true
        $tk.RedirectStandardOutput = $true
        $tk.RedirectStandardError = $true
        $tk.CreateNoWindow = $true

        $tkProc = [System.Diagnostics.Process]::Start($tk)
        if ($null -eq $tkProc) {
          $result.error = 'HELPER_START_FAILED'
        } else {
          try { $tkProc.StandardInput.Close() } catch {}
          $result.helperPid = $tkProc.Id
          $result.observerError = Record-TestPid -LogPath $PidLogPath -Kind 'helper' -PidVal $tkProc.Id -SimulateFailure $SimHelperObsFail
          # Drain stdout and stderr asynchronously immediately so large output cannot deadlock pipes
          $tkOutTask = $tkProc.StandardOutput.ReadToEndAsync()
          $tkErrTask = $tkProc.StandardError.ReadToEndAsync()

          $tkExited = $tkProc.WaitForExit($timeoutMs)
          if (-not $tkExited) {
            $result.timedOut = $true
            $hc = Terminate-HelperBounded -TkProc $tkProc -HelperPid $result.helperPid -InitialWaitMs $initialWaitMs -SecondaryTimeoutMs $secondaryTimeoutMs -PreKillDelayMs $preKillDelayMs -SimInitialKillFail $simKillFail -SimInitialWaitTimeout $simInitialWaitTimeout -SimSecondaryFail $simSecondaryFail -SecondaryOverride $secOverride -PidLogPath $PidLogPath
            $result.helperExited = [bool]$hc.helperExited
            $result.error = "HELPER_TIMED_OUT($($timeoutMs)ms)_$($hc.outcome)(helperPid=$($result.helperPid), helperExited=$($result.helperExited), secondaryPid=$($hc.secondaryPid), secondaryOutcome=$($hc.secondaryOutcome), secondaryExited=$($hc.secondaryExited), fallbackPid=$($hc.fallbackPid), fallbackOutcome=$($hc.fallbackOutcome), fallbackExited=$($hc.fallbackExited), fallbackHandleCleanupConfirmed=$($hc.fallbackHandleCleanupConfirmed), fallbackCleanupConfirmed=$($hc.fallbackCleanupConfirmed), initialKillError=$($hc.initialError), secondaryKillError=$($hc.secondaryError), secondaryCleanupError=$($hc.secondaryCleanupError), fallbackError=$($hc.fallbackError), fallbackCleanupError=$($hc.fallbackCleanupError))"
            if ($hc.secondaryObserverError) {
              if ($result.observerError) { $result.observerError = "$($result.observerError) | $($hc.secondaryObserverError)" } else { $result.observerError = $hc.secondaryObserverError }
            }
          } else {
            $result.helperExited = [bool]$tkProc.HasExited
            $result.exitCode = $tkProc.ExitCode
            $errSnippet = ''
            if ($null -ne $tkOutTask) { [void]$tkOutTask.Wait(500) }
            if ($null -ne $tkErrTask -and $tkErrTask.Wait(500)) {
              $rawErr = $tkErrTask.Result.Trim()
              if ($rawErr.Length -gt 256) { $rawErr = $rawErr.Substring(0, 256) + '...' }
              $errSnippet = $rawErr
            }
            if ($result.helperExited -and $result.exitCode -eq 0) {
              $result.ok = $true
            } else {
              $result.error = "TASKKILL_EXIT_$($result.exitCode)(helperPid=$($result.helperPid), $errSnippet)"
            }
          }
        }
      } catch {
        $excMsg = "HELPER_EXCEPTION($($_.Exception.Message))"
        if ($null -ne $tkProc) {
          try {
            if (-not $tkProc.HasExited) {
              $hc = Terminate-HelperBounded -TkProc $tkProc -HelperPid $result.helperPid -InitialWaitMs $initialWaitMs -SecondaryTimeoutMs $secondaryTimeoutMs -PreKillDelayMs 0 -SimInitialKillFail $false -SimInitialWaitTimeout $false -SimSecondaryFail $simSecondaryFail -SecondaryOverride $secOverride -PidLogPath $PidLogPath
              $result.helperExited = [bool]$hc.helperExited
              $excMsg = "$excMsg; CATCH_CLEANUP_$($hc.outcome)(helperPid=$($result.helperPid), helperExited=$($result.helperExited), secondaryPid=$($hc.secondaryPid), secondaryOutcome=$($hc.secondaryOutcome), secondaryExited=$($hc.secondaryExited), fallbackPid=$($hc.fallbackPid), fallbackOutcome=$($hc.fallbackOutcome), fallbackExited=$($hc.fallbackExited), fallbackHandleCleanupConfirmed=$($hc.fallbackHandleCleanupConfirmed), fallbackCleanupConfirmed=$($hc.fallbackCleanupConfirmed), initialKillError=$($hc.initialError), secondaryKillError=$($hc.secondaryError), secondaryCleanupError=$($hc.secondaryCleanupError), fallbackError=$($hc.fallbackError), fallbackCleanupError=$($hc.fallbackCleanupError))"
              if ($hc.secondaryObserverError) {
                if ($result.observerError) { $result.observerError = "$($result.observerError) | $($hc.secondaryObserverError)" } else { $result.observerError = $hc.secondaryObserverError }
              }
            } else {
              $result.helperExited = $true
            }
          } catch {
            try { $result.helperExited = [bool]$tkProc.HasExited } catch { $result.helperExited = $false }
            $excMsg = "$excMsg; HELPER_CATCH_KILL_ERROR($($_.Exception.Message))"
          }
        }
        if ($result.error) {
          $result.error = "$($result.error); $excMsg"
        } else {
          $result.error = $excMsg
        }
      } finally {
        if ($null -ne $tkProc) {
          try {
            $tkProc.Dispose()
            if ($simDisposeFail) {
              throw 'SIMULATED_HELPER_DISPOSE_FAILURE'
            }
          } catch {
            $result.ok = $false
            $dispErr = "HELPER_DISPOSE_FAILED($($_.Exception.Message))"
            if ($result.error) {
              $result.error = "$($result.error); $dispErr"
            } else {
              $result.error = $dispErr
            }
          }
        }
      }
      return $result
    }

    function Terminate-ChildFailClosed {
      param($Proc, [string]$Mode, $HelperOverride, [string]$PidLogPath, [bool]$SimHelperObsFail)
      $childPid = $Proc.Id
      $outcome = 'TERMINATION_UNCONFIRMED'
      $taskkillError = $null
      $fallbackError = $null
      $helperObserverError = $null
      $helperPid = $null
      $parentExited = $false

      $simTaskkillFail = ($Mode -eq 'ASSIGN_FAILED_TASKKILL_FAILED' -or $Mode -eq 'ASSIGN_FAILED_UNCONFIRMED' -or $Mode -eq 'TERMINATE_JOB_FAILED_FALLBACK_FAILED')
      $simKillFail = ($Mode -eq 'ASSIGN_FAILED_UNCONFIRMED' -or $Mode -eq 'TERMINATE_JOB_FAILED_FALLBACK_FAILED')

      if ($Proc.HasExited) {
        return @{
          confirmed = $false; outcome = 'PROCESS_ONLY_TERMINATED'; pid = $childPid; helperPid = $null
          parentExited = $true; taskkillError = 'PARENT_ALREADY_EXITED_DESCENDANTS_UNCONFIRMED'; fallbackError = $null
          helperObserverError = $null
        }
      }

      # 1. Attempt Windows process-tree termination via bounded helper
      $tkOk = $false
      if ($simTaskkillFail) {
        $taskkillError = 'SIMULATED_TASKKILL_FAILURE'
      } else {
        $helperRes = Invoke-BoundedTreeKillHelper -TargetPid $childPid -Override $HelperOverride -PidLogPath $PidLogPath -SimHelperObsFail $SimHelperObsFail
        $helperPid = $helperRes.helperPid
        $tkOk = [bool]$helperRes.ok
        $taskkillError = $helperRes.error
        $helperObserverError = $helperRes.observerError
      }

      $waitOk = $Proc.WaitForExit(2000)
      $parentExited = [bool]$Proc.HasExited

      if ($tkOk -and $waitOk -and $parentExited) {
        return @{
          confirmed = $true; outcome = 'PROCESS_TREE_TERMINATED'; pid = $childPid; helperPid = $helperPid
          parentExited = $true; taskkillError = $null; fallbackError = $null
          helperObserverError = $helperObserverError
        }
      }

      # 2. Best-effort parent-only containment when tree termination failed or could not be confirmed
      if ($simKillFail) {
        $fallbackError = 'SIMULATED_PARENT_KILL_FAILURE'
      } else {
        try {
          if (-not $Proc.HasExited) {
            $Proc.Kill()
          }
          $Proc.WaitForExit(2000) | Out-Null
          $parentExited = [bool]$Proc.HasExited
        } catch {
          $fallbackError = $_.Exception.Message
          try { $parentExited = [bool]$Proc.HasExited } catch { $parentExited = $false }
        }
      }

      if ($parentExited) {
        $outcome = 'PROCESS_ONLY_TERMINATED'
      } else {
        $outcome = 'TERMINATION_UNCONFIRMED'
      }

      return @{
        confirmed = $false; outcome = $outcome; pid = $childPid; helperPid = $helperPid
        parentExited = $parentExited; taskkillError = $taskkillError; fallbackError = $fallbackError
        helperObserverError = $helperObserverError
      }
    }

    $cfg = $env:GOV_JOB_CFG | ConvertFrom-Json
    $job = [IntPtr]::Zero
    $proc = $null
    $primaryError = $null
    $assignedToJob = $false
    $cleanupAttempted = $false
    $parentObserverError = $null
    try {
      if ($cfg.testFailMode -eq 'CREATE_FAILED') {
        throw 'JOB_OBJECT_CREATE_FAILED: simulated creation failure'
      }
      $simSetInfo = ($cfg.testFailMode -eq 'SET_INFO_FAILED')
      $job = [GovJobRunner]::CreateKillOnCloseJob($simSetInfo)
      if ($job -eq [IntPtr]::Zero) {
        throw 'JOB_OBJECT_CREATE_FAILED: null handle'
      }
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      $psi = New-Object System.Diagnostics.ProcessStartInfo
      $psi.FileName = $cfg.executable
      $psi.Arguments = [string]$cfg.argumentsLine
      $psi.WorkingDirectory = $cfg.cwd
      $psi.UseShellExecute = $false
      $psi.RedirectStandardInput = $true
      $psi.RedirectStandardOutput = $true
      $psi.RedirectStandardError = $true
      $psi.CreateNoWindow = $true
      $psi.Environment.Clear()
      foreach ($prop in $cfg.env.PSObject.Properties) {
        $psi.Environment[$prop.Name] = [string]$prop.Value
      }
      $proc = [System.Diagnostics.Process]::Start($psi)
      if ($null -eq $proc) {
        throw 'PROCESS_START_FAILED'
      }
      try { $proc.StandardInput.Close() } catch {}
      $parentObserverError = Record-TestPid -LogPath ([string]$cfg.pidLogPath) -Kind 'parent' -PidVal $proc.Id -SimulateFailure ([bool]$cfg.simulateParentObserverFailure)
      $isSimAssignFail = ($cfg.testFailMode -eq 'ASSIGN_FAILED' -or $cfg.testFailMode -eq 'ASSIGN_FAILED_TASKKILL_FAILED' -or $cfg.testFailMode -eq 'ASSIGN_FAILED_UNCONFIRMED')
      if ($isSimAssignFail -or (-not [GovJobRunner]::AssignProcessToJobObject($job, $proc.Handle))) {
        $err = if ($isSimAssignFail) { 5 } else { [System.Runtime.InteropServices.Marshal]::GetLastWin32Error() }
        $cleanupAttempted = $true
        $term = Terminate-ChildFailClosed -Proc $proc -Mode ([string]$cfg.testFailMode) -HelperOverride $cfg.taskkillOverride -PidLogPath ([string]$cfg.pidLogPath) -SimHelperObsFail ([bool]$cfg.simulateHelperObserverFailure)
        $obsSuffix = ''
        if ($parentObserverError) { $obsSuffix = "$obsSuffix | $parentObserverError" }
        if ($term.helperObserverError) { $obsSuffix = "$obsSuffix | $($term.helperObserverError)" }
        if ($term.confirmed) {
          throw "JOB_OBJECT_ASSIGN_FAILED(err=$err) | CLEANUP_CONFIRMED(outcome=$($term.outcome), pid=$($term.pid), helperPid=$($term.helperPid), parentExited=$($term.parentExited))$obsSuffix"
        } else {
          throw "JOB_OBJECT_ASSIGN_FAILED(err=$err) | FATAL_CLEANUP_FAILED(outcome=$($term.outcome), pid=$($term.pid), helperPid=$($term.helperPid), parentExited=$($term.parentExited), taskkillError=$($term.taskkillError), fallbackError=$($term.fallbackError))$obsSuffix"
        }
      }
      $assignedToJob = $true
      $outTask = $proc.StandardOutput.ReadToEndAsync()
      $errTask = $proc.StandardError.ReadToEndAsync()
      $exited = $proc.WaitForExit([int]$cfg.timeoutMs)
      $timedOut = $false
      if (-not $exited) {
        $timedOut = $true
        $isSimTermFail = ($cfg.testFailMode -eq 'TERMINATE_JOB_FAILED' -or $cfg.testFailMode -eq 'TERMINATE_JOB_FAILED_FALLBACK_FAILED')
        if ($isSimTermFail -or (-not [GovJobRunner]::TerminateJobObject($job, 124))) {
          $err = if ($isSimTermFail) { 5 } else { [System.Runtime.InteropServices.Marshal]::GetLastWin32Error() }
          $cleanupAttempted = $true
          $term = Terminate-ChildFailClosed -Proc $proc -Mode ([string]$cfg.testFailMode) -HelperOverride $cfg.taskkillOverride -PidLogPath ([string]$cfg.pidLogPath) -SimHelperObsFail ([bool]$cfg.simulateHelperObserverFailure)
          $obsSuffix = ''
          if ($parentObserverError) { $obsSuffix = "$obsSuffix | $parentObserverError" }
          if ($term.helperObserverError) { $obsSuffix = "$obsSuffix | $($term.helperObserverError)" }
          if ($term.confirmed) {
            throw "JOB_OBJECT_TERMINATE_FAILED(err=$err) | FALLBACK_CONFIRMED(outcome=$($term.outcome), pid=$($term.pid), helperPid=$($term.helperPid), parentExited=$($term.parentExited))$obsSuffix"
          } else {
            throw "JOB_OBJECT_TERMINATE_FAILED(err=$err) | FATAL_CLEANUP_FAILED(outcome=$($term.outcome), pid=$($term.pid), helperPid=$($term.helperPid), parentExited=$($term.parentExited), taskkillError=$($term.taskkillError), fallbackError=$($term.fallbackError))$obsSuffix"
          }
        }
        $proc.WaitForExit(2000) | Out-Null
      }
      $sw.Stop()
      if ($parentObserverError) {
        throw "$parentObserverError | PROCESS_CONTAINED_AND_EXITED(pid=$($proc.Id), timedOut=$timedOut, hasExited=$($proc.HasExited))"
      }
      $stdout = if ($outTask.Wait(1000)) { $outTask.Result } else { '' }
      $stderr = if ($errTask.Wait(1000)) { $errTask.Result } else { '' }
      $maxB = [int]$cfg.maxOutputBytes
      $trunc = $false
      if ($stdout.Length -gt $maxB) { $stdout = $stdout.Substring(0, $maxB); $trunc = $true }
      if ($stderr.Length -gt $maxB) { $stderr = $stderr.Substring(0, $maxB); $trunc = $true }
      @{
        exitCode = if ($timedOut) { $null } else { $proc.ExitCode }
        timedOut = $timedOut
        durationMs = [int]$sw.ElapsedMilliseconds
        stdout = $stdout
        stderr = $stderr
        truncated = $trunc
      } | ConvertTo-Json -Compress
    } catch {
      $primaryError = $_.Exception.Message
      if ($null -ne $proc -and (-not $assignedToJob) -and (-not $cleanupAttempted)) {
        try {
          $cleanupAttempted = $true
          $term = Terminate-ChildFailClosed -Proc $proc -Mode ([string]$cfg.testFailMode) -HelperOverride $cfg.taskkillOverride -PidLogPath ([string]$cfg.pidLogPath) -SimHelperObsFail ([bool]$cfg.simulateHelperObserverFailure)
          $obsSuffix = ''
          if ($parentObserverError) { $obsSuffix = "$obsSuffix | $parentObserverError" }
          if ($term.helperObserverError) { $obsSuffix = "$obsSuffix | $($term.helperObserverError)" }
          $primaryError = "$primaryError | UNEXPECTED_PRE_ASSIGN_CLEANUP(confirmed=$($term.confirmed), outcome=$($term.outcome), pid=$($term.pid), helperPid=$($term.helperPid), parentExited=$($term.parentExited), taskkillError=$($term.taskkillError), fallbackError=$($term.fallbackError))$obsSuffix"
          throw $primaryError
        } catch {
          if ($_.Exception.Message -ne $primaryError) {
            $primaryError = "$primaryError | UNEXPECTED_PRE_ASSIGN_CLEANUP_ERROR($($_.Exception.Message))"
          }
          throw $primaryError
        }
      }
      throw
    } finally {
      if ($null -ne $proc) {
        try { $proc.Dispose() } catch {}
      }
      if ($job -ne [IntPtr]::Zero) {
        if (-not [GovJobRunner]::CloseHandle($job)) {
          if ($primaryError) {
            throw "$primaryError | JOB_OBJECT_CLOSE_HANDLE_FAILED"
          }
          throw 'JOB_OBJECT_CLOSE_HANDLE_FAILED'
        }
      }
    }
  `;

  const taskkillOverride = testOptions?.taskkillOverride
    ? {
        executable: testOptions.taskkillOverride.executable,
        argumentsLine: testOptions.taskkillOverride.args.map(quoteWinArg).join(' '),
        timeoutMs: testOptions.taskkillOverride.timeoutMs ?? 3000,
        initialHelperKillWaitMs: testOptions.taskkillOverride.initialHelperKillWaitMs ?? 1500,
        secondaryHelperTimeoutMs: testOptions.taskkillOverride.secondaryHelperTimeoutMs ?? 1500,
        helperPreKillDelayMs: testOptions.taskkillOverride.helperPreKillDelayMs ?? 0,
        simulateHelperKillFailure: testOptions.taskkillOverride.simulateHelperKillFailure ?? false,
        simulateInitialKillWaitTimeout: testOptions.taskkillOverride.simulateInitialKillWaitTimeout ?? false,
        simulateSecondaryHelperKillFailure: testOptions.taskkillOverride.simulateSecondaryHelperKillFailure ?? false,
        simulateHelperDisposeFailure: testOptions.taskkillOverride.simulateHelperDisposeFailure ?? false,
        secondaryOverride: testOptions.taskkillOverride.secondaryOverride
          ? {
              executable: testOptions.taskkillOverride.secondaryOverride.executable,
              argumentsLine: testOptions.taskkillOverride.secondaryOverride.args.map(quoteWinArg).join(' '),
              timeoutMs: testOptions.taskkillOverride.secondaryOverride.timeoutMs ?? 1500,
              initialKillWaitMs: testOptions.taskkillOverride.secondaryOverride.initialKillWaitMs ?? 1500,
              fallbackTimeoutMs: testOptions.taskkillOverride.secondaryOverride.fallbackTimeoutMs ?? 1500,
              preKillDelayMs: testOptions.taskkillOverride.secondaryOverride.preKillDelayMs ?? 0,
              simulateKillFailure: testOptions.taskkillOverride.secondaryOverride.simulateKillFailure ?? false,
              simulateInitialWaitTimeout: testOptions.taskkillOverride.secondaryOverride.simulateInitialWaitTimeout ?? false,
              simulateFallbackKillFailure: testOptions.taskkillOverride.secondaryOverride.simulateFallbackKillFailure ?? false,
              simulateDisposeFailure: testOptions.taskkillOverride.secondaryOverride.simulateDisposeFailure ?? false,
              fallbackOverride: testOptions.taskkillOverride.secondaryOverride.fallbackOverride
                ? {
                    executable: testOptions.taskkillOverride.secondaryOverride.fallbackOverride.executable,
                    argumentsLine: testOptions.taskkillOverride.secondaryOverride.fallbackOverride.args.map(quoteWinArg).join(' '),
                    timeoutMs: testOptions.taskkillOverride.secondaryOverride.fallbackOverride.timeoutMs ?? 1500,
                    initialKillWaitMs: testOptions.taskkillOverride.secondaryOverride.fallbackOverride.initialKillWaitMs ?? 1500,
                    preKillDelayMs: testOptions.taskkillOverride.secondaryOverride.fallbackOverride.preKillDelayMs ?? 0,
                    simulateKillFailure: testOptions.taskkillOverride.secondaryOverride.fallbackOverride.simulateKillFailure ?? false,
                    simulateInitialWaitTimeout: testOptions.taskkillOverride.secondaryOverride.fallbackOverride.simulateInitialWaitTimeout ?? false,
                    simulateForceTerminateFailure: testOptions.taskkillOverride.secondaryOverride.fallbackOverride.simulateForceTerminateFailure ?? false,
                    simulateWin32OpenProcessFailure: testOptions.taskkillOverride.secondaryOverride.fallbackOverride.simulateWin32OpenProcessFailure ?? false,
                    simulateWin32TerminateProcessFailure: testOptions.taskkillOverride.secondaryOverride.fallbackOverride.simulateWin32TerminateProcessFailure ?? false,
                    simulateWin32CloseHandleFailure: testOptions.taskkillOverride.secondaryOverride.fallbackOverride.simulateWin32CloseHandleFailure ?? false,
                    simulateDisposeFailure: testOptions.taskkillOverride.secondaryOverride.fallbackOverride.simulateDisposeFailure ?? false,
                    simulateObserverFailure: testOptions.taskkillOverride.secondaryOverride.fallbackOverride.simulateObserverFailure ?? false,
                  }
                : null,
            }
          : null,
      }
    : null;

  const payload = JSON.stringify({
    executable: manifest.executable,
    argumentsLine: manifest.args.map(quoteWinArg).join(' '),
    cwd: manifest.cwd,
    env: sanitizedEnv,
    timeoutMs: manifest.timeoutMs,
    maxOutputBytes: manifest.maxOutputBytes,
    testFailMode: testOptions?.failMode ?? null,
    taskkillOverride,
    pidLogPath: testOptions?.pidLogPath ?? null,
    simulateParentObserverFailure: testOptions?.simulateParentObserverFailure ?? false,
    simulateHelperObserverFailure: testOptions?.simulateHelperObserverFailure ?? false,
  });

  const raw = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', '-'],
    {
      input: psScript + '\n',
      encoding: 'utf8',
      env: { ...process.env, GOV_JOB_CFG: payload },
      windowsHide: true,
    },
  );
  const parsed = JSON.parse(raw.trim()) as Omit<JobRunResult, 'profileId' | 'profileVersion' | 'manifestHash'>;
  return {
    profileId: manifest.profileId,
    profileVersion: manifest.profileVersion,
    manifestHash: manifest.manifestHash,
    ...parsed,
  };
}

export const runBoundedValidationProfileForTest = executeBoundedValidationProfileInternal;
