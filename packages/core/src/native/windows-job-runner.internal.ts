import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { SecretRedactor } from '../redaction.ts';
import type { ValidationManifest } from '../types.ts';
import {
  buildSanitizedChildEnv,
  computeManifestHash,
  isDeniedSecretEnvKey,
  type JobRunResult,
  type ValidationProfileRegistry,
} from './windows-job-runner.ts';

/**
 * Internal-only Windows Job Object runner with test/failure-injection and PID observation hooks.
 * NOT exported from `packages/core/src/index.ts`.
 */

export type JobRunnerTestFailMode =
  | 'CREATE_FAILED'
  | 'SET_INFO_FAILED'
  | 'CREATE_PROCESS_FAILED'
  | 'START_STDOUT_INIT_FAILED'
  | 'START_STDERR_INIT_FAILED'
  | 'START_PIPE_CLOSE_FAILED'
  | 'START_PIPE_CLOSE_FAILED_IN_READ'
  | 'START_PIPE_CLOSE_FAILED_IN_WRITE'
  | 'START_PIPE_CLOSE_FAILED_OUT_WRITE'
  | 'START_PIPE_CLOSE_FAILED_ERR_WRITE'
  | 'START_PIPE_CLOSE_FAILED_OUT_READ'
  | 'START_PIPE_CLOSE_FAILED_ERR_READ'
  | 'START_PIPE_RETRY_SUCCESS'
  | 'START_PIPE_RETRY_FAILED'
  | 'START_SAFEHANDLE_DISPOSE_FAILED'
  | 'START_STREAM_DISPOSE_FAILED'
  | 'START_MULTI_CLEANUP_FAILED'
  | 'START_CLEANUP_TERM_FAILED'
  | 'START_CLEANUP_PROC_CLOSE_FAILED'
  | 'START_CLEANUP_THREAD_CLOSE_FAILED'
  | 'ASSIGN_FAILED'
  | 'ASSIGN_FAILED_TASKKILL_FAILED'
  | 'ASSIGN_FAILED_UNCONFIRMED'
  | 'RESUME_FAILED'
  | 'TERMINATE_JOB_FAILED'
  | 'TERMINATE_JOB_FAILED_FALLBACK_FAILED'
  | 'PROCESS_HANDLE_CLOSE_FAILED';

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
  return executeBoundedValidationManifestInternal(manifest, registry.redactor, testOptions);
}

function executeBoundedValidationManifestInternal(
  manifest: Readonly<ValidationManifest>,
  redactor: SecretRedactor,
  testOptions?: JobRunnerTestOptions,
): JobRunResult {
  const sanitizedEnv = buildSanitizedChildEnv(manifest.envAllowlist, process.env);

  const psScript = `
    $code = @'
    using System;
    using System.Collections;
    using System.Collections.Generic;
    using System.ComponentModel;
    using System.Diagnostics;
    using System.IO;
    using System.Runtime.InteropServices;
    using System.Text;
    using System.Threading.Tasks;
    using Microsoft.Win32.SafeHandles;

    public sealed class GovBoundedPipeReader {
      public long TotalBytes;
      public bool Truncated;
      private readonly int _maxBytes;
      private readonly Stream _stream;
      private readonly MemoryStream _retained;
      private readonly Task _drainTask;

      public GovBoundedPipeReader(Stream stream, int maxBytes) {
        _stream = stream;
        _maxBytes = maxBytes < 0 ? 0 : maxBytes;
        _retained = new MemoryStream(_maxBytes > 0 && _maxBytes < 65536 ? _maxBytes : 0);
        _drainTask = Task.Run(() => DrainLoop());
      }

      private void DrainLoop() {
        byte[] buf = new byte[4096];
        try {
          while (true) {
            int n = _stream.Read(buf, 0, buf.Length);
            if (n <= 0) break;
            TotalBytes += n;
            int remaining = _maxBytes - (int)_retained.Length;
            if (remaining > 0) {
              int toWrite = n < remaining ? n : remaining;
              _retained.Write(buf, 0, toWrite);
              if (n > remaining) {
                Truncated = true;
              }
            } else {
              Truncated = true;
            }
          }
        } catch (ObjectDisposedException) {
        } catch (IOException) {
        }
      }

      public bool Wait(int timeoutMs) {
        return _drainTask.Wait(timeoutMs);
      }

      public string DecodeBoundedUtf8() {
        byte[] arr = _retained.ToArray();
        int len = arr.Length;
        if (len == 0) return "";
        if (Truncated) {
          // Trim any incomplete trailing UTF-8 sequence at the byte cap
          int idx = len - 1;
          while (idx >= 0 && idx >= len - 4 && (arr[idx] & 0xC0) == 0x80) {
            idx--;
          }
          if (idx >= 0 && (arr[idx] & 0x80) != 0) {
            byte lead = arr[idx];
            int expectedLen = 1;
            if ((lead & 0xE0) == 0xC0) expectedLen = 2;
            else if ((lead & 0xF0) == 0xE0) expectedLen = 3;
            else if ((lead & 0xF8) == 0xF0) expectedLen = 4;
            if (idx + expectedLen > len) {
              len = idx;
            }
          }
        }
        return Encoding.UTF8.GetString(arr, 0, len);
      }
    }

    public sealed class GovSuspendedProcess {
      public IntPtr ProcessHandle;
      public IntPtr ThreadHandle;
      public int Id;
      public StreamReader StandardOutput;
      public StreamReader StandardError;
      private bool _handlesClosed;

      public bool HasExited {
        get {
          if (ProcessHandle == IntPtr.Zero || _handlesClosed) return true;
          return GovJobRunner.WaitForSingleObject(ProcessHandle, 0) == 0;
        }
      }

      public int ExitCode {
        get {
          uint code = 0;
          if (!GovJobRunner.GetExitCodeProcess(ProcessHandle, out code)) {
            throw new Win32Exception(Marshal.GetLastWin32Error());
          }
          return unchecked((int)code);
        }
      }

      public bool WaitForExit(int timeoutMs) {
        if (ProcessHandle == IntPtr.Zero || _handlesClosed) return true;
        uint waitMs = timeoutMs < 0 ? 0xFFFFFFFFu : (uint)timeoutMs;
        return GovJobRunner.WaitForSingleObject(ProcessHandle, waitMs) == 0;
      }

      public void Kill() {
        if (ProcessHandle == IntPtr.Zero || _handlesClosed) return;
        if (!GovJobRunner.TerminateProcess(ProcessHandle, 1)) {
          if (!HasExited) {
            throw new Win32Exception(Marshal.GetLastWin32Error());
          }
        }
      }

      public uint Resume(bool simulateResumeFailure) {
        if (simulateResumeFailure) {
          throw new InvalidOperationException("PROCESS_RESUME_FAILED: err=5");
        }
        uint prev = GovJobRunner.ResumeThread(ThreadHandle);
        if (prev == 0xFFFFFFFFu) {
          int err = Marshal.GetLastWin32Error();
          throw new InvalidOperationException("PROCESS_RESUME_FAILED: err=" + err);
        }
        return prev;
      }

      public string CloseHandlesDetailed(bool simulateCloseFailure) {
        if (_handlesClosed) return null;
        _handlesClosed = true;
        var errs = new List<string>();
        try { if (StandardOutput != null) StandardOutput.Dispose(); } catch (Exception ex) { errs.Add("STDOUT_DISPOSE_FAILED(" + ex.Message + ")"); }
        try { if (StandardError != null) StandardError.Dispose(); } catch (Exception ex) { errs.Add("STDERR_DISPOSE_FAILED(" + ex.Message + ")"); }
        if (ThreadHandle != IntPtr.Zero) {
          bool tClosed = GovJobRunner.CloseHandle(ThreadHandle);
          int tErr = tClosed ? 0 : Marshal.GetLastWin32Error();
          ThreadHandle = IntPtr.Zero;
          if (!tClosed) errs.Add("THREAD_CLOSE_HANDLE_FAILED(err=" + tErr + ")");
        }
        if (ProcessHandle != IntPtr.Zero) {
          bool pClosed = GovJobRunner.CloseHandle(ProcessHandle);
          int pErr = pClosed ? 0 : Marshal.GetLastWin32Error();
          ProcessHandle = IntPtr.Zero;
          if (simulateCloseFailure) {
            errs.Add("PROCESS_HANDLE_CLOSE_FAILED(err=6)");
          } else if (!pClosed) {
            errs.Add("PROCESS_HANDLE_CLOSE_FAILED(err=" + pErr + ")");
          }
        }
        return errs.Count > 0 ? string.Join("; ", errs.ToArray()) : null;
      }
    }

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
        ref STARTUPINFOEX lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);
      [DllImport("kernel32.dll", SetLastError = true)]
      public static extern bool InitializeProcThreadAttributeList(IntPtr lpAttributeList, int dwAttributeCount, int dwFlags, ref IntPtr lpSize);
      [DllImport("kernel32.dll", SetLastError = true)]
      public static extern bool UpdateProcThreadAttribute(IntPtr lpAttributeList, uint dwFlags, IntPtr Attribute, IntPtr lpValue, IntPtr cbSize, IntPtr lpPreviousValue, IntPtr lpReturnSize);
      [DllImport("kernel32.dll", SetLastError = true)]
      public static extern void DeleteProcThreadAttributeList(IntPtr lpAttributeList);
      [DllImport("kernel32.dll", SetLastError = true)]
      public static extern uint ResumeThread(IntPtr hThread);
      [DllImport("kernel32.dll", SetLastError = true)]
      public static extern bool CreatePipe(out IntPtr hReadPipe, out IntPtr hWritePipe, ref SECURITY_ATTRIBUTES lpPipeAttributes, uint nSize);
      [DllImport("kernel32.dll", SetLastError = true)]
      public static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);
      [DllImport("kernel32.dll", SetLastError = true)]
      public static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
      [DllImport("kernel32.dll", SetLastError = true)]
      public static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

      [StructLayout(LayoutKind.Sequential)]
      public struct SECURITY_ATTRIBUTES {
        public int nLength;
        public IntPtr lpSecurityDescriptor;
        public bool bInheritHandle;
      }

      [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
      public struct STARTUPINFO {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
      }

      [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
      public struct STARTUPINFOEX {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
      }

      [StructLayout(LayoutKind.Sequential)]
      public struct PROCESS_INFORMATION {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
      }

      public static bool IsOsPidAlive(int pid) {
        if (pid <= 0) return false;
        Process p = null;
        try {
          p = Process.GetProcessById(pid);
          return !p.HasExited;
        } catch (ArgumentException) {
          return false;
        } catch {
          return true;
        } finally {
          if (p != null) {
            try { p.Dispose(); } catch {}
          }
        }
      }

      private static bool ShouldSimulatePipePersistentFail(string name, string failMode) {
        if (string.IsNullOrEmpty(failMode)) return false;
        if (failMode == "START_PIPE_CLOSE_FAILED" && name == "hInWrite") return true;
        if (failMode == "START_PIPE_CLOSE_FAILED_IN_READ" && name == "hInRead") return true;
        if (failMode == "START_PIPE_CLOSE_FAILED_IN_WRITE" && name == "hInWrite") return true;
        if (failMode == "START_PIPE_CLOSE_FAILED_OUT_WRITE" && name == "hOutWrite") return true;
        if (failMode == "START_PIPE_CLOSE_FAILED_ERR_WRITE" && name == "hErrWrite") return true;
        if (failMode == "START_PIPE_CLOSE_FAILED_OUT_READ" && name == "hOutRead") return true;
        if (failMode == "START_PIPE_CLOSE_FAILED_ERR_READ" && name == "hErrRead") return true;
        if (failMode == "START_PIPE_RETRY_FAILED" && name == "hInWrite") return true;
        if (failMode == "START_MULTI_CLEANUP_FAILED" && (name == "hOutRead" || name == "hErrRead")) return true;
        return false;
      }

      private static bool CloseOwnedPipeWithRetry(ref IntPtr handle, string name, string failMode, List<string> released, List<string> unresolved) {
        if (handle == IntPtr.Zero) return true;
        bool simPersist = ShouldSimulatePipePersistentFail(name, failMode);
        bool simTransient = (failMode == "START_PIPE_RETRY_SUCCESS" && name == "hInWrite");

        bool ok1 = false;
        int err1 = 0;
        if (simPersist || simTransient) {
          ok1 = false;
          err1 = 6;
        } else {
          ok1 = CloseHandle(handle);
          err1 = ok1 ? 0 : Marshal.GetLastWin32Error();
        }
        if (ok1) {
          handle = IntPtr.Zero;
          released.Add(name);
          return true;
        }

        // Bounded 1-time retry on preserved handle reference
        bool ok2 = false;
        int err2 = 0;
        if (simPersist) {
          ok2 = false;
          err2 = 6;
        } else {
          ok2 = CloseHandle(handle);
          err2 = ok2 ? 0 : Marshal.GetLastWin32Error();
        }
        if (ok2) {
          handle = IntPtr.Zero;
          released.Add(name + "(retryOk)");
          return true;
        }

        unresolved.Add(name + "(err=" + err1 + ", retryErr=" + err2 + ", retryFailed=True)");
        return false;
      }

      private static void DisposeStreamResource(IDisposable res, string name, bool simFail, List<string> released, List<string> unresolved, ref int failCount) {
        if (res == null) return;
        try {
          res.Dispose();
          if (simFail) {
            throw new InvalidOperationException("SIMULATED_" + name + "_FAILED");
          }
          released.Add(name);
        } catch (Exception ex) {
          failCount++;
          unresolved.Add(name + "(" + ex.Message + ")");
        }
      }

      public static GovSuspendedProcess StartSuspended(string executable, string argumentsLine, string cwd, IDictionary envDict, string startFailMode, string pidLogPath) {
        if (startFailMode == "CREATE_PROCESS_FAILED") {
          throw new InvalidOperationException("CREATE_PROCESS_FAILED: err=5");
        }
        var sa = new SECURITY_ATTRIBUTES();
        sa.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
        sa.bInheritHandle = true;

        IntPtr hInRead = IntPtr.Zero, hInWrite = IntPtr.Zero;
        IntPtr hOutRead = IntPtr.Zero, hOutWrite = IntPtr.Zero;
        IntPtr hErrRead = IntPtr.Zero, hErrWrite = IntPtr.Zero;
        IntPtr envPtr = IntPtr.Zero;
        IntPtr attrList = IntPtr.Zero;
        IntPtr handleArrayPtr = IntPtr.Zero;
        bool attrListInit = false;

        IntPtr hProcess = IntPtr.Zero;
        IntPtr hThread = IntPtr.Zero;
        int childPid = 0;
        bool transferred = false;
        bool ranCatchCleanup = false;
        Exception caughtInitEx = null;
        SafeFileHandle safeOut = null;
        SafeFileHandle safeErr = null;
        FileStream outStream = null;
        FileStream errStream = null;
        StreamReader outReader = null;
        StreamReader errReader = null;
        var released = new List<string>();
        var unresolved = new List<string>();

        try {
          if (!CreatePipe(out hInRead, out hInWrite, ref sa, 0)) throw new InvalidOperationException("CREATE_PIPE_IN_FAILED: err=" + Marshal.GetLastWin32Error());
          if (!SetHandleInformation(hInWrite, 1, 0)) throw new InvalidOperationException("SET_PIPE_IN_INFO_FAILED: err=" + Marshal.GetLastWin32Error());

          if (!CreatePipe(out hOutRead, out hOutWrite, ref sa, 0)) throw new InvalidOperationException("CREATE_PIPE_OUT_FAILED: err=" + Marshal.GetLastWin32Error());
          if (!SetHandleInformation(hOutRead, 1, 0)) throw new InvalidOperationException("SET_PIPE_OUT_INFO_FAILED: err=" + Marshal.GetLastWin32Error());

          if (!CreatePipe(out hErrRead, out hErrWrite, ref sa, 0)) throw new InvalidOperationException("CREATE_PIPE_ERR_FAILED: err=" + Marshal.GetLastWin32Error());
          if (!SetHandleInformation(hErrRead, 1, 0)) throw new InvalidOperationException("SET_PIPE_ERR_INFO_FAILED: err=" + Marshal.GetLastWin32Error());

          var envSb = new StringBuilder();
          if (envDict != null) {
            var keys = new List<string>();
            foreach (DictionaryEntry de in envDict) {
              if (de.Key != null) keys.Add(de.Key.ToString());
            }
            keys.Sort(StringComparer.OrdinalIgnoreCase);
            foreach (string k in keys) {
              object val = envDict[k];
              envSb.Append(k).Append('=').Append(val == null ? "" : val.ToString()).Append((char)0);
            }
          }
          if (envSb.Length == 0) envSb.Append((char)0);
          envSb.Append((char)0);
          envPtr = Marshal.StringToHGlobalUni(envSb.ToString());

          var siEx = new STARTUPINFOEX();
          siEx.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
          siEx.StartupInfo.dwFlags = 0x00000100; // STARTF_USESTDHANDLES
          siEx.StartupInfo.hStdInput = hInRead;
          siEx.StartupInfo.hStdOutput = hOutWrite;
          siEx.StartupInfo.hStdError = hErrWrite;

          IntPtr[] inheritHandles = new IntPtr[] { hInRead, hOutWrite, hErrWrite };
          handleArrayPtr = Marshal.AllocHGlobal(IntPtr.Size * inheritHandles.Length);
          Marshal.Copy(inheritHandles, 0, handleArrayPtr, inheritHandles.Length);
          IntPtr attrSize = IntPtr.Zero;
          InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref attrSize);
          attrList = Marshal.AllocHGlobal(attrSize);
          if (!InitializeProcThreadAttributeList(attrList, 1, 0, ref attrSize)) {
            throw new InvalidOperationException("INIT_PROC_THREAD_ATTR_FAILED: err=" + Marshal.GetLastWin32Error());
          }
          attrListInit = true;
          if (!UpdateProcThreadAttribute(attrList, 0, (IntPtr)0x00020002, handleArrayPtr, (IntPtr)(IntPtr.Size * inheritHandles.Length), IntPtr.Zero, IntPtr.Zero)) {
            throw new InvalidOperationException("UPDATE_PROC_THREAD_ATTR_FAILED: err=" + Marshal.GetLastWin32Error());
          }
          siEx.lpAttributeList = attrList;

          string quotedExe = executable.IndexOf(' ') >= 0 ? (char)34 + executable + (char)34 : executable;
          var cmdSb = new StringBuilder(string.IsNullOrEmpty(argumentsLine) ? quotedExe : (quotedExe + " " + argumentsLine));

          PROCESS_INFORMATION pi;
          // CREATE_SUSPENDED (0x4) | CREATE_NO_WINDOW (0x08000000) | CREATE_UNICODE_ENVIRONMENT (0x00000400) | EXTENDED_STARTUPINFO_PRESENT (0x00080000)
          uint flags = 0x00000004u | 0x08000000u | 0x00000400u | 0x00080000u;
          if (!CreateProcessW(executable, cmdSb, IntPtr.Zero, IntPtr.Zero, true, flags, envPtr, cwd, ref siEx, out pi)) {
            int err = Marshal.GetLastWin32Error();
            throw new InvalidOperationException("CREATE_PROCESS_FAILED: err=" + err);
          }

          // Capture and own hProcess + hThread immediately after CreateProcessW succeeds
          hProcess = pi.hProcess;
          hThread = pi.hThread;
          childPid = pi.dwProcessId;

          if (!string.IsNullOrEmpty(pidLogPath)) {
            try {
              string line = "{" + (char)34 + "kind" + (char)34 + ":" + (char)34 + "parent" + (char)34 + "," + (char)34 + "pid" + (char)34 + ":" + childPid + "}" + Environment.NewLine;
              File.AppendAllText(pidLogPath, line);
            } catch {}
          }

          bool pInR = CloseOwnedPipeWithRetry(ref hInRead, "hInRead", startFailMode, released, unresolved);
          bool pInW = CloseOwnedPipeWithRetry(ref hInWrite, "hInWrite", startFailMode, released, unresolved);
          bool pOutW = CloseOwnedPipeWithRetry(ref hOutWrite, "hOutWrite", startFailMode, released, unresolved);
          bool pErrW = CloseOwnedPipeWithRetry(ref hErrWrite, "hErrWrite", startFailMode, released, unresolved);
          if (!(pInR && pInW && pOutW && pErrW)) {
            throw new InvalidOperationException("START_PIPE_CLOSE_FAILED(" + string.Join("; ", unresolved.ToArray()) + ")");
          }

          if (startFailMode == "START_STDOUT_INIT_FAILED" ||
              startFailMode == "START_PIPE_CLOSE_FAILED_OUT_READ" ||
              startFailMode == "START_PIPE_CLOSE_FAILED_ERR_READ" ||
              startFailMode == "START_PIPE_RETRY_SUCCESS" ||
              startFailMode == "START_MULTI_CLEANUP_FAILED" ||
              startFailMode == "START_CLEANUP_TERM_FAILED" ||
              startFailMode == "START_CLEANUP_PROC_CLOSE_FAILED" ||
              startFailMode == "START_CLEANUP_THREAD_CLOSE_FAILED") {
            throw new InvalidOperationException("START_STDOUT_INIT_FAILED");
          }

          safeOut = new SafeFileHandle(hOutRead, true);
          hOutRead = IntPtr.Zero;
          if (startFailMode == "START_SAFEHANDLE_DISPOSE_FAILED") {
            throw new InvalidOperationException("START_STDOUT_INIT_FAILED");
          }
          outStream = new FileStream(safeOut, FileAccess.Read, 4096, false);
          safeOut = null;
          outReader = new StreamReader(outStream, Encoding.UTF8);
          outStream = null;

          if (startFailMode == "START_STDERR_INIT_FAILED" || startFailMode == "START_STREAM_DISPOSE_FAILED") {
            throw new InvalidOperationException("START_STDERR_INIT_FAILED");
          }
          safeErr = new SafeFileHandle(hErrRead, true);
          hErrRead = IntPtr.Zero;
          errStream = new FileStream(safeErr, FileAccess.Read, 4096, false);
          safeErr = null;
          errReader = new StreamReader(errStream, Encoding.UTF8);
          errStream = null;

          var proc = new GovSuspendedProcess();
          proc.ProcessHandle = hProcess;
          proc.ThreadHandle = hThread;
          proc.Id = childPid;
          proc.StandardOutput = outReader;
          proc.StandardError = errReader;
          transferred = true;
          hProcess = IntPtr.Zero;
          hThread = IntPtr.Zero;
          outReader = null;
          errReader = null;
          return proc;
        } catch (Exception initEx) {
          caughtInitEx = initEx;
          if (!transferred && hProcess != IntPtr.Zero) {
            ranCatchCleanup = true;
            bool termOk = false;
            int termErr = 0;
            if (startFailMode == "START_CLEANUP_TERM_FAILED") {
              termErr = 5;
            } else {
              termOk = TerminateProcess(hProcess, 1);
              if (!termOk) termErr = Marshal.GetLastWin32Error();
            }
            bool waitOk = (WaitForSingleObject(hProcess, 2000) == 0);
            bool osAlive = IsOsPidAlive(childPid);
            bool procDead = (termOk && waitOk && !osAlive);

            var cleanupErrs = new List<string>();
            if (!termOk) cleanupErrs.Add("TERM_FAILED(err=" + termErr + ")");
            if (!waitOk) cleanupErrs.Add("WAIT_TIMED_OUT");
            if (osAlive) cleanupErrs.Add("OS_PID_STILL_ALIVE");

            bool threadClosed = true;
            if (hThread != IntPtr.Zero) {
              bool realTClosed = CloseHandle(hThread);
              int tErr = realTClosed ? 0 : Marshal.GetLastWin32Error();
              hThread = IntPtr.Zero;
              if (startFailMode == "START_CLEANUP_THREAD_CLOSE_FAILED") {
                threadClosed = false;
                cleanupErrs.Add("THREAD_CLOSE_HANDLE_FAILED(err=6)");
                unresolved.Add("hThread(err=6)");
              } else if (!realTClosed) {
                threadClosed = false;
                cleanupErrs.Add("THREAD_CLOSE_HANDLE_FAILED(err=" + tErr + ")");
                unresolved.Add("hThread(err=" + tErr + ")");
              } else {
                released.Add("hThread");
              }
            }

            bool procClosed = true;
            bool realPClosed = CloseHandle(hProcess);
            int pErr = realPClosed ? 0 : Marshal.GetLastWin32Error();
            hProcess = IntPtr.Zero;
            if (startFailMode == "START_CLEANUP_PROC_CLOSE_FAILED" || startFailMode == "START_MULTI_CLEANUP_FAILED") {
              procClosed = false;
              cleanupErrs.Add("PROCESS_HANDLE_CLOSE_FAILED(err=6)");
              unresolved.Add("hProcess(err=6)");
            } else if (!realPClosed) {
              procClosed = false;
              cleanupErrs.Add("PROCESS_HANDLE_CLOSE_FAILED(err=" + pErr + ")");
              unresolved.Add("hProcess(err=" + pErr + ")");
            } else {
              released.Add("hProcess");
            }
            bool procHandlesConfirmed = (threadClosed && procClosed);

            // Clean up any owned managed stream layer without double-close
            int streamFails = 0;
            bool simSafeFail = (startFailMode == "START_SAFEHANDLE_DISPOSE_FAILED");
            bool simStreamFail = (startFailMode == "START_STREAM_DISPOSE_FAILED");
            if (outReader != null) {
              DisposeStreamResource(outReader, "STDOUT_STREAM_DISPOSE", simStreamFail, released, unresolved, ref streamFails);
              outReader = null;
            } else if (outStream != null) {
              DisposeStreamResource(outStream, "STDOUT_FILESTREAM_DISPOSE", false, released, unresolved, ref streamFails);
              outStream = null;
            } else if (safeOut != null) {
              DisposeStreamResource(safeOut, "STDOUT_SAFEHANDLE_DISPOSE", simSafeFail, released, unresolved, ref streamFails);
              safeOut = null;
            }
            if (errReader != null) {
              DisposeStreamResource(errReader, "STDERR_STREAM_DISPOSE", false, released, unresolved, ref streamFails);
              errReader = null;
            } else if (errStream != null) {
              DisposeStreamResource(errStream, "STDERR_FILESTREAM_DISPOSE", false, released, unresolved, ref streamFails);
              errStream = null;
            } else if (safeErr != null) {
              DisposeStreamResource(safeErr, "STDERR_SAFEHANDLE_DISPOSE", false, released, unresolved, ref streamFails);
              safeErr = null;
            }
            bool streamsConfirmed = (streamFails == 0);

            // Close any remaining un-transferred pipe handles with bounded retry
            int pipeFails = 0;
            if (!CloseOwnedPipeWithRetry(ref hInRead, "hInRead", startFailMode, released, unresolved)) pipeFails++;
            if (!CloseOwnedPipeWithRetry(ref hInWrite, "hInWrite", startFailMode, released, unresolved)) pipeFails++;
            if (!CloseOwnedPipeWithRetry(ref hOutRead, "hOutRead", startFailMode, released, unresolved)) pipeFails++;
            if (!CloseOwnedPipeWithRetry(ref hOutWrite, "hOutWrite", startFailMode, released, unresolved)) pipeFails++;
            if (!CloseOwnedPipeWithRetry(ref hErrRead, "hErrRead", startFailMode, released, unresolved)) pipeFails++;
            if (!CloseOwnedPipeWithRetry(ref hErrWrite, "hErrWrite", startFailMode, released, unresolved)) pipeFails++;
            // Note: if an earlier pipe close failed before catch, unresolved already recorded it
            bool pipeHandlesConfirmed = (pipeFails == 0 && !initEx.Message.StartsWith("START_PIPE_CLOSE_FAILED"));

            string releasedStr = "[" + string.Join(", ", released.ToArray()) + "]";
            string unresolvedStr = "[" + string.Join(", ", unresolved.ToArray()) + "]";
            string diag;
            if (procDead && procHandlesConfirmed && pipeHandlesConfirmed && streamsConfirmed) {
              diag = "START_INIT_CLEANUP_CONFIRMED(pid=" + childPid + ", procDead=True, procHandlesConfirmed=True, pipeHandlesConfirmed=True, streamsConfirmed=True, released=" + releasedStr + ")";
            } else {
              diag = "FATAL_START_INIT_CLEANUP_FAILED(pid=" + childPid + ", termOk=" + termOk + ", waitOk=" + waitOk + ", osAlive=" + osAlive + ", procDead=" + procDead + ", procHandlesConfirmed=" + procHandlesConfirmed + ", pipeHandlesConfirmed=" + pipeHandlesConfirmed + ", streamsConfirmed=" + streamsConfirmed + ", released=" + releasedStr + ", unresolved=" + unresolvedStr + ", errors=" + string.Join("; ", cleanupErrs.ToArray()) + ")";
            }
            throw new InvalidOperationException(initEx.Message + " | " + diag, initEx);
          }
          throw;
        } finally {
          if (attrListInit) DeleteProcThreadAttributeList(attrList);
          if (attrList != IntPtr.Zero) Marshal.FreeHGlobal(attrList);
          if (handleArrayPtr != IntPtr.Zero) Marshal.FreeHGlobal(handleArrayPtr);
          if (envPtr != IntPtr.Zero) Marshal.FreeHGlobal(envPtr);
          var finallyPipeErrs = new List<string>();
          try { if (outReader != null) outReader.Dispose(); } catch (Exception ex) { finallyPipeErrs.Add("outReader(" + ex.Message + ")"); }
          try { if (errReader != null) errReader.Dispose(); } catch (Exception ex) { finallyPipeErrs.Add("errReader(" + ex.Message + ")"); }
          try { if (outStream != null) outStream.Dispose(); } catch (Exception ex) { finallyPipeErrs.Add("outStream(" + ex.Message + ")"); }
          try { if (errStream != null) errStream.Dispose(); } catch (Exception ex) { finallyPipeErrs.Add("errStream(" + ex.Message + ")"); }
          try { if (safeOut != null) safeOut.Dispose(); } catch (Exception ex) { finallyPipeErrs.Add("safeOut(" + ex.Message + ")"); }
          try { if (safeErr != null) safeErr.Dispose(); } catch (Exception ex) { finallyPipeErrs.Add("safeErr(" + ex.Message + ")"); }
          if (hInRead != IntPtr.Zero) { if (!CloseHandle(hInRead)) finallyPipeErrs.Add("hInRead"); hInRead = IntPtr.Zero; }
          if (hInWrite != IntPtr.Zero) { if (!CloseHandle(hInWrite)) finallyPipeErrs.Add("hInWrite"); hInWrite = IntPtr.Zero; }
          if (hOutRead != IntPtr.Zero) { if (!CloseHandle(hOutRead)) finallyPipeErrs.Add("hOutRead"); hOutRead = IntPtr.Zero; }
          if (hOutWrite != IntPtr.Zero) { if (!CloseHandle(hOutWrite)) finallyPipeErrs.Add("hOutWrite"); hOutWrite = IntPtr.Zero; }
          if (hErrRead != IntPtr.Zero) { if (!CloseHandle(hErrRead)) finallyPipeErrs.Add("hErrRead"); hErrRead = IntPtr.Zero; }
          if (hErrWrite != IntPtr.Zero) { if (!CloseHandle(hErrWrite)) finallyPipeErrs.Add("hErrWrite"); hErrWrite = IntPtr.Zero; }
          if (!ranCatchCleanup && !transferred && finallyPipeErrs.Count > 0) {
            string prefix = caughtInitEx != null ? (caughtInitEx.Message + " | ") : "";
            throw new InvalidOperationException(prefix + "FINALLY_PIPE_CLOSE_FAILED(" + string.Join(", ", finallyPipeErrs.ToArray()) + ")", caughtInitEx);
          }
        }
      }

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
        secondaryHandleCleanupConfirmed = $true
        secondaryCleanupConfirmed = $false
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
            $secRes.secondaryHandleCleanupConfirmed = $false
            $dErr = "SECONDARY_DISPOSE_FAILED($($_.Exception.Message))"
            if ($secRes.cleanupError) { $secRes.cleanupError = "$($secRes.cleanupError); $dErr" } else { $secRes.cleanupError = $dErr }
            if ($secRes.secondaryOutcome -eq 'SECONDARY_COMPLETED') {
              $secRes.secondaryOutcome = 'SECONDARY_DISPOSE_FAILED'
            }
          }
        }
        $badSecOutcomes = @('SECONDARY_DISPOSE_FAILED', 'SECONDARY_STILL_ALIVE', 'SECONDARY_TERMINATION_UNCONFIRMED', 'SECONDARY_EXITED_BUT_FALLBACK_UNCONFIRMED', 'SECONDARY_NOT_STARTED')
        $secRes.secondaryCleanupConfirmed = ([bool]$secRes.secondaryExited -and [bool]$secRes.secondaryHandleCleanupConfirmed -and ($badSecOutcomes -notcontains $secRes.secondaryOutcome))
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
          secondaryHandleCleanupConfirmed = $null
          secondaryCleanupConfirmed = $null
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
          secondaryHandleCleanupConfirmed = $null
          secondaryCleanupConfirmed = $null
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
      $secondaryConfirmed = [bool]$sec.secondaryCleanupConfirmed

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
        secondaryHandleCleanupConfirmed = $sec.secondaryHandleCleanupConfirmed
        secondaryCleanupConfirmed = $sec.secondaryCleanupConfirmed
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
            $result.error = "HELPER_TIMED_OUT($($timeoutMs)ms)_$($hc.outcome)(helperPid=$($result.helperPid), helperExited=$($result.helperExited), secondaryPid=$($hc.secondaryPid), secondaryOutcome=$($hc.secondaryOutcome), secondaryExited=$($hc.secondaryExited), secondaryHandleCleanupConfirmed=$($hc.secondaryHandleCleanupConfirmed), secondaryCleanupConfirmed=$($hc.secondaryCleanupConfirmed), fallbackPid=$($hc.fallbackPid), fallbackOutcome=$($hc.fallbackOutcome), fallbackExited=$($hc.fallbackExited), fallbackHandleCleanupConfirmed=$($hc.fallbackHandleCleanupConfirmed), fallbackCleanupConfirmed=$($hc.fallbackCleanupConfirmed), initialKillError=$($hc.initialError), secondaryKillError=$($hc.secondaryError), secondaryCleanupError=$($hc.secondaryCleanupError), fallbackError=$($hc.fallbackError), fallbackCleanupError=$($hc.fallbackCleanupError))"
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
              $excMsg = "$excMsg; CATCH_CLEANUP_$($hc.outcome)(helperPid=$($result.helperPid), helperExited=$($result.helperExited), secondaryPid=$($hc.secondaryPid), secondaryOutcome=$($hc.secondaryOutcome), secondaryExited=$($hc.secondaryExited), secondaryHandleCleanupConfirmed=$($hc.secondaryHandleCleanupConfirmed), secondaryCleanupConfirmed=$($hc.secondaryCleanupConfirmed), fallbackPid=$($hc.fallbackPid), fallbackOutcome=$($hc.fallbackOutcome), fallbackExited=$($hc.fallbackExited), fallbackHandleCleanupConfirmed=$($hc.fallbackHandleCleanupConfirmed), fallbackCleanupConfirmed=$($hc.fallbackCleanupConfirmed), initialKillError=$($hc.initialError), secondaryKillError=$($hc.secondaryError), secondaryCleanupError=$($hc.secondaryCleanupError), fallbackError=$($hc.fallbackError), fallbackCleanupError=$($hc.fallbackCleanupError))"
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
      $envTable = @{}
      foreach ($prop in $cfg.env.PSObject.Properties) {
        $envTable[$prop.Name] = [string]$prop.Value
      }
      $proc = [GovJobRunner]::StartSuspended($cfg.executable, [string]$cfg.argumentsLine, $cfg.cwd, $envTable, [string]$cfg.testFailMode, [string]$cfg.pidLogPath)
      $parentObserverError = Record-TestPid -LogPath ([string]$cfg.pidLogPath) -Kind 'parent' -PidVal $proc.Id -SimulateFailure ([bool]$cfg.simulateParentObserverFailure)
      $isSimAssignFail = ($cfg.testFailMode -eq 'ASSIGN_FAILED' -or $cfg.testFailMode -eq 'ASSIGN_FAILED_TASKKILL_FAILED' -or $cfg.testFailMode -eq 'ASSIGN_FAILED_UNCONFIRMED')
      if ($isSimAssignFail -or (-not [GovJobRunner]::AssignProcessToJobObject($job, $proc.ProcessHandle))) {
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
      try {
        [void]$proc.Resume($cfg.testFailMode -eq 'RESUME_FAILED')
      } catch {
        $resumeErr = $_.Exception.Message
        $cleanupAttempted = $true
        $jobTermOk = [GovJobRunner]::TerminateJobObject($job, 124)
        $waitAfterResumeFail = $proc.WaitForExit(2000)
        $osAliveAfterResumeFail = Test-OsPidAlive -PidVal $proc.Id
        if ((-not $jobTermOk) -or $osAliveAfterResumeFail) {
          $term = Terminate-ChildFailClosed -Proc $proc -Mode ([string]$cfg.testFailMode) -HelperOverride $cfg.taskkillOverride -PidLogPath ([string]$cfg.pidLogPath) -SimHelperObsFail ([bool]$cfg.simulateHelperObserverFailure)
          throw "$resumeErr | RESUME_FAILURE_CLEANUP(jobTermOk=$jobTermOk, confirmed=$($term.confirmed), outcome=$($term.outcome), pid=$($term.pid), osAlive=$(Test-OsPidAlive -PidVal $proc.Id))"
        }
        throw "$resumeErr | RESUME_FAILURE_CLEANUP_CONFIRMED(jobTermOk=$jobTermOk, waitOk=$waitAfterResumeFail, osAlive=$osAliveAfterResumeFail, pid=$($proc.Id))"
      }
      $maxB = [int]$cfg.maxOutputBytes
      $outReaderBounded = New-Object GovBoundedPipeReader($proc.StandardOutput.BaseStream, $maxB)
      $errReaderBounded = New-Object GovBoundedPipeReader($proc.StandardError.BaseStream, $maxB)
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
      [void]$outReaderBounded.Wait(1000)
      [void]$errReaderBounded.Wait(1000)
      $stdout = $outReaderBounded.DecodeBoundedUtf8()
      $stderr = $errReaderBounded.DecodeBoundedUtf8()
      $trunc = ([bool]$outReaderBounded.Truncated -or [bool]$errReaderBounded.Truncated)
      @{
        exitCode = if ($timedOut) { $null } else { $proc.ExitCode }
        timedOut = $timedOut
        durationMs = [int]$sw.ElapsedMilliseconds
        stdout = $stdout
        stderr = $stderr
        truncated = $trunc
        stdoutBytes = [int64]$outReaderBounded.TotalBytes
        stderrBytes = [int64]$errReaderBounded.TotalBytes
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
      $procCloseErr = $null
      if ($null -ne $proc) {
        try {
          $procCloseErr = $proc.CloseHandlesDetailed($cfg.testFailMode -eq 'PROCESS_HANDLE_CLOSE_FAILED')
        } catch {
          $procCloseErr = "PROCESS_HANDLE_CLOSE_EXCEPTION($($_.Exception.Message))"
        }
      }
      $jobCloseOk = $true
      if ($job -ne [IntPtr]::Zero) {
        $jobCloseOk = [GovJobRunner]::CloseHandle($job)
      }
      $closeErrors = @()
      if ($procCloseErr) { $closeErrors += $procCloseErr }
      if (-not $jobCloseOk) { $closeErrors += 'JOB_OBJECT_CLOSE_HANDLE_FAILED' }
      if ($closeErrors.Count -gt 0) {
        $closeSummary = ($closeErrors -join ' | ')
        if ($primaryError) {
          throw "$primaryError | $closeSummary"
        }
        throw $closeSummary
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
    stdout: redactor.redactString(parsed.stdout),
    stderr: redactor.redactString(parsed.stderr),
  };
}

export function runBoundedValidationProfileForTest(
  manifest: ValidationManifest,
  testOptions?: JobRunnerTestOptions & { redactor?: SecretRedactor },
): JobRunResult {
  if (
    !manifest ||
    !manifest.profileId?.trim() ||
    !manifest.profileVersion?.trim() ||
    !manifest.executable?.trim() ||
    !manifest.cwd?.trim() ||
    !Array.isArray(manifest.args) ||
    !Array.isArray(manifest.envAllowlist) ||
    !Number.isFinite(manifest.timeoutMs) ||
    manifest.timeoutMs <= 0 ||
    !Number.isFinite(manifest.maxOutputBytes) ||
    manifest.maxOutputBytes < 0 ||
    typeof manifest.manifestHash !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(manifest.manifestHash)
  ) {
    throw new Error(`INVALID_VALIDATION_MANIFEST: ${manifest?.profileId ?? 'unknown'}`);
  }
  for (const envKey of manifest.envAllowlist) {
    if (isDeniedSecretEnvKey(envKey)) {
      throw new Error(`SECRET_ENV_KEY_DENIED: ${envKey}`);
    }
  }
  const expectedHash = computeManifestHash({
    profileId: manifest.profileId,
    profileVersion: manifest.profileVersion,
    executable: manifest.executable,
    args: manifest.args,
    cwd: manifest.cwd,
    envAllowlist: manifest.envAllowlist,
    timeoutMs: manifest.timeoutMs,
    maxOutputBytes: manifest.maxOutputBytes,
  });
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  const actualBuf = Buffer.from(manifest.manifestHash.toLowerCase(), 'hex');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    throw new Error(`MANIFEST_HASH_MISMATCH_ON_TEST: ${manifest.profileId}`);
  }
  const frozen: Readonly<ValidationManifest> = Object.freeze({
    profileId: manifest.profileId,
    profileVersion: manifest.profileVersion,
    executable: manifest.executable,
    args: Object.freeze([...manifest.args]) as unknown as string[],
    cwd: manifest.cwd,
    envAllowlist: Object.freeze([...manifest.envAllowlist]) as unknown as string[],
    timeoutMs: manifest.timeoutMs,
    maxOutputBytes: manifest.maxOutputBytes,
    manifestHash: expectedHash,
  });
  return executeBoundedValidationManifestInternal(
    frozen,
    testOptions?.redactor ?? new SecretRedactor(),
    testOptions,
  );
}
