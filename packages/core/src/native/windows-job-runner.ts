import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { ValidationManifest } from '../types.ts';

/**
 * Scoped Windows native Job Object runner + ODD-07 immutable manifest-hash verifier.
 * - Callers supply `profileId` only; server resolves & verifies `manifestHash` internally.
 * - Runs child inside a Windows Job Object with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE.
 * - Strips Governance secrets via explicit envAllowlist.
 */

export function computeManifestHash(manifest: Omit<ValidationManifest, 'manifestHash'>): string {
  const canonical = JSON.stringify({
    profileId: manifest.profileId,
    profileVersion: manifest.profileVersion,
    executable: manifest.executable,
    args: manifest.args,
    cwd: manifest.cwd,
    envAllowlist: [...manifest.envAllowlist].sort(),
    timeoutMs: manifest.timeoutMs,
    maxOutputBytes: manifest.maxOutputBytes,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export interface JobRunResult {
  profileId: string;
  profileVersion: string;
  manifestHash: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export class ValidationProfileRegistry {
  private readonly manifests = new Map<string, ValidationManifest>();

  registerApprovedManifest(manifest: ValidationManifest): void {
    const expected = computeManifestHash({
      profileId: manifest.profileId,
      profileVersion: manifest.profileVersion,
      executable: manifest.executable,
      args: manifest.args,
      cwd: manifest.cwd,
      envAllowlist: manifest.envAllowlist,
      timeoutMs: manifest.timeoutMs,
      maxOutputBytes: manifest.maxOutputBytes,
    });
    if (expected !== manifest.manifestHash) {
      throw new Error(`MANIFEST_HASH_MISMATCH_ON_REGISTER: ${manifest.profileId}`);
    }
    this.manifests.set(manifest.profileId, { ...manifest, args: [...manifest.args], envAllowlist: [...manifest.envAllowlist] });
  }

  resolveAndVerify(profileId: string): ValidationManifest {
    const m = this.manifests.get(profileId);
    if (!m) {
      throw new Error(`UNKNOWN_VALIDATION_PROFILE: ${profileId}`);
    }
    const recomputed = computeManifestHash({
      profileId: m.profileId,
      profileVersion: m.profileVersion,
      executable: m.executable,
      args: m.args,
      cwd: m.cwd,
      envAllowlist: m.envAllowlist,
      timeoutMs: m.timeoutMs,
      maxOutputBytes: m.maxOutputBytes,
    });
    if (recomputed !== m.manifestHash) {
      throw new Error(`MANIFEST_TAMPERED: ${profileId}`);
    }
    return m;
  }
}

export type JobRunnerTestFailMode =
  | 'CREATE_FAILED'
  | 'SET_INFO_FAILED'
  | 'ASSIGN_FAILED'
  | 'ASSIGN_FAILED_TASKKILL_FAILED'
  | 'ASSIGN_FAILED_UNCONFIRMED'
  | 'TERMINATE_JOB_FAILED'
  | 'TERMINATE_JOB_FAILED_FALLBACK_FAILED';

export interface TaskkillHelperTestOverride {
  executable: string;
  args: string[];
  timeoutMs?: number;
  simulateHelperKillFailure?: boolean;
  simulateHelperDisposeFailure?: boolean;
}

export function runBoundedValidationProfile(
  registry: ValidationProfileRegistry,
  profileId: string,
  options?: {
    _testFailMode?: JobRunnerTestFailMode;
    _testTaskkillOverride?: TaskkillHelperTestOverride;
    _testPidLogPath?: string;
  },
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
      param([string]$LogPath, [string]$Kind, [int]$PidVal)
      if ([string]::IsNullOrEmpty($LogPath)) { return }
      $line = '{"kind":"' + $Kind + '","pid":' + $PidVal + '}' + [Environment]::NewLine
      [System.IO.File]::AppendAllText($LogPath, $line)
    }

    function Invoke-BoundedTreeKillHelper {
      param([int]$TargetPid, $Override, [string]$PidLogPath)
      $result = @{
        ok = $false
        helperPid = $null
        helperExited = $false
        timedOut = $false
        exitCode = $null
        error = $null
      }
      $tkProc = $null
      $tkOutTask = $null
      $tkErrTask = $null
      $timeoutMs = 3000
      $simKillFail = $false
      $simDisposeFail = $false

      try {
        $tk = New-Object System.Diagnostics.ProcessStartInfo
        if ($null -ne $Override) {
          $tk.FileName = [string]$Override.executable
          $tk.Arguments = [string]$Override.argumentsLine
          if ($null -ne $Override.timeoutMs) { $timeoutMs = [int]$Override.timeoutMs }
          $simKillFail = [bool]$Override.simulateHelperKillFailure
          $simDisposeFail = [bool]$Override.simulateHelperDisposeFailure
        } else {
          $tk.FileName = 'taskkill.exe'
          $tk.Arguments = "/PID $TargetPid /T /F"
        }
        $tk.UseShellExecute = $false
        $tk.RedirectStandardOutput = $true
        $tk.RedirectStandardError = $true
        $tk.CreateNoWindow = $true

        $tkProc = [System.Diagnostics.Process]::Start($tk)
        if ($null -eq $tkProc) {
          $result.error = 'HELPER_START_FAILED'
        } else {
          $result.helperPid = $tkProc.Id
          Record-TestPid -LogPath $PidLogPath -Kind 'helper' -PidVal $tkProc.Id
          # Drain stdout and stderr asynchronously immediately so large output cannot deadlock pipes
          $tkOutTask = $tkProc.StandardOutput.ReadToEndAsync()
          $tkErrTask = $tkProc.StandardError.ReadToEndAsync()

          $tkExited = $tkProc.WaitForExit($timeoutMs)
          if (-not $tkExited) {
            $result.timedOut = $true
            if ($simKillFail) {
              $result.helperExited = [bool]$tkProc.HasExited
              $result.error = "HELPER_TIMED_OUT($($timeoutMs)ms)_AND_HELPER_TERMINATION_FAILED(helperPid=$($result.helperPid))"
            } else {
              try {
                if (-not $tkProc.HasExited) { $tkProc.Kill() }
                $killWait = $tkProc.WaitForExit(1500)
                $result.helperExited = [bool]$tkProc.HasExited
                $result.error = "HELPER_TIMED_OUT($($timeoutMs)ms)_HELPER_KILLED_EXITED=$($result.helperExited)(helperPid=$($result.helperPid), waitOk=$killWait)"
              } catch {
                try { $result.helperExited = [bool]$tkProc.HasExited } catch { $result.helperExited = $false }
                $result.error = "HELPER_TIMED_OUT($($timeoutMs)ms)_HELPER_KILL_ERROR(helperPid=$($result.helperPid), $($_.Exception.Message))"
              }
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
        $result.error = "HELPER_EXCEPTION($($_.Exception.Message))"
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
      param($Proc, [string]$Mode, $HelperOverride, [string]$PidLogPath)
      $childPid = $Proc.Id
      $outcome = 'TERMINATION_UNCONFIRMED'
      $taskkillError = $null
      $fallbackError = $null
      $helperPid = $null
      $parentExited = $false

      $simTaskkillFail = ($Mode -eq 'ASSIGN_FAILED_TASKKILL_FAILED' -or $Mode -eq 'ASSIGN_FAILED_UNCONFIRMED' -or $Mode -eq 'TERMINATE_JOB_FAILED_FALLBACK_FAILED')
      $simKillFail = ($Mode -eq 'ASSIGN_FAILED_UNCONFIRMED' -or $Mode -eq 'TERMINATE_JOB_FAILED_FALLBACK_FAILED')

      if ($Proc.HasExited) {
        return @{
          confirmed = $false; outcome = 'PROCESS_ONLY_TERMINATED'; pid = $childPid; helperPid = $null
          parentExited = $true; taskkillError = 'PARENT_ALREADY_EXITED_DESCENDANTS_UNCONFIRMED'; fallbackError = $null
        }
      }

      # 1. Attempt Windows process-tree termination via bounded helper
      $tkOk = $false
      if ($simTaskkillFail) {
        $taskkillError = 'SIMULATED_TASKKILL_FAILURE'
      } else {
        $helperRes = Invoke-BoundedTreeKillHelper -TargetPid $childPid -Override $HelperOverride -PidLogPath $PidLogPath
        $helperPid = $helperRes.helperPid
        $tkOk = [bool]$helperRes.ok
        $taskkillError = $helperRes.error
      }

      $waitOk = $Proc.WaitForExit(2000)
      $parentExited = [bool]$Proc.HasExited

      if ($tkOk -and $waitOk -and $parentExited) {
        return @{
          confirmed = $true; outcome = 'PROCESS_TREE_TERMINATED'; pid = $childPid; helperPid = $helperPid
          parentExited = $true; taskkillError = $null; fallbackError = $null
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
      }
    }

    $cfg = $env:GOV_JOB_CFG | ConvertFrom-Json
    $job = [IntPtr]::Zero
    $proc = $null
    $primaryError = $null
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
      Record-TestPid -LogPath ([string]$cfg.pidLogPath) -Kind 'parent' -PidVal $proc.Id
      $isSimAssignFail = ($cfg.testFailMode -eq 'ASSIGN_FAILED' -or $cfg.testFailMode -eq 'ASSIGN_FAILED_TASKKILL_FAILED' -or $cfg.testFailMode -eq 'ASSIGN_FAILED_UNCONFIRMED')
      if ($isSimAssignFail -or (-not [GovJobRunner]::AssignProcessToJobObject($job, $proc.Handle))) {
        $err = if ($isSimAssignFail) { 5 } else { [System.Runtime.InteropServices.Marshal]::GetLastWin32Error() }
        $term = Terminate-ChildFailClosed -Proc $proc -Mode ([string]$cfg.testFailMode) -HelperOverride $cfg.taskkillOverride -PidLogPath ([string]$cfg.pidLogPath)
        if ($term.confirmed) {
          throw "JOB_OBJECT_ASSIGN_FAILED(err=$err) | CLEANUP_CONFIRMED(outcome=$($term.outcome), pid=$($term.pid), helperPid=$($term.helperPid), parentExited=$($term.parentExited))"
        } else {
          throw "JOB_OBJECT_ASSIGN_FAILED(err=$err) | FATAL_CLEANUP_FAILED(outcome=$($term.outcome), pid=$($term.pid), helperPid=$($term.helperPid), parentExited=$($term.parentExited), taskkillError=$($term.taskkillError), fallbackError=$($term.fallbackError))"
        }
      }
      $outTask = $proc.StandardOutput.ReadToEndAsync()
      $errTask = $proc.StandardError.ReadToEndAsync()
      $exited = $proc.WaitForExit([int]$cfg.timeoutMs)
      $timedOut = $false
      if (-not $exited) {
        $timedOut = $true
        $isSimTermFail = ($cfg.testFailMode -eq 'TERMINATE_JOB_FAILED' -or $cfg.testFailMode -eq 'TERMINATE_JOB_FAILED_FALLBACK_FAILED')
        if ($isSimTermFail -or (-not [GovJobRunner]::TerminateJobObject($job, 124))) {
          $err = if ($isSimTermFail) { 5 } else { [System.Runtime.InteropServices.Marshal]::GetLastWin32Error() }
          $term = Terminate-ChildFailClosed -Proc $proc -Mode ([string]$cfg.testFailMode) -HelperOverride $cfg.taskkillOverride -PidLogPath ([string]$cfg.pidLogPath)
          if ($term.confirmed) {
            throw "JOB_OBJECT_TERMINATE_FAILED(err=$err) | FALLBACK_CONFIRMED(outcome=$($term.outcome), pid=$($term.pid), helperPid=$($term.helperPid), parentExited=$($term.parentExited))"
          } else {
            throw "JOB_OBJECT_TERMINATE_FAILED(err=$err) | FATAL_CLEANUP_FAILED(outcome=$($term.outcome), pid=$($term.pid), helperPid=$($term.helperPid), parentExited=$($term.parentExited), taskkillError=$($term.taskkillError), fallbackError=$($term.fallbackError))"
          }
        }
        $proc.WaitForExit(2000) | Out-Null
      }
      $sw.Stop()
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

  const quoteWinArg = (arg: string): string => {
    if (arg.length > 0 && !/[\s"\\]/.test(arg)) return arg;
    return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
  };

  const taskkillOverride = options?._testTaskkillOverride
    ? {
        executable: options._testTaskkillOverride.executable,
        argumentsLine: options._testTaskkillOverride.args.map(quoteWinArg).join(' '),
        timeoutMs: options._testTaskkillOverride.timeoutMs ?? 3000,
        simulateHelperKillFailure: options._testTaskkillOverride.simulateHelperKillFailure ?? false,
        simulateHelperDisposeFailure: options._testTaskkillOverride.simulateHelperDisposeFailure ?? false,
      }
    : null;

  const payload = JSON.stringify({
    executable: manifest.executable,
    argumentsLine: manifest.args.map(quoteWinArg).join(' '),
    cwd: manifest.cwd,
    env: sanitizedEnv,
    timeoutMs: manifest.timeoutMs,
    maxOutputBytes: manifest.maxOutputBytes,
    testFailMode: options?._testFailMode ?? null,
    taskkillOverride,
    pidLogPath: options?._testPidLogPath ?? null,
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
