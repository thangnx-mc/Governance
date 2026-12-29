import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AuditAndEvidenceStore } from '../audit-evidence.ts';
import { DisabledOwnerApprovalChannel, type OwnerApprovalChannel, type OwnerAuthorizationToken } from '../owner-authority.ts';
import { SecretRedactor } from '../redaction.ts';
import { trustedApply, trustedGetPrototypeOf } from '../trusted-invocation.internal.ts';
import type { ValidationManifest } from '../types.ts';
import { readSecretDpapiFile } from './windows-dpapi-acl.ts';
import { resolveSystemExecutable, withSafeChildEnv } from './windows-executables.ts';

const redactStringTrusted = SecretRedactor.prototype.redactString;
const appendAuditTrusted = AuditAndEvidenceStore.prototype.appendAudit;
const verifyApprovalTrusted = DisabledOwnerApprovalChannel.prototype.verify;
const consumeApprovalTrusted = DisabledOwnerApprovalChannel.prototype.consume;

/**
 * Scoped Windows native Job Object runner + ODD-07 immutable manifest-hash verifier.
 * - Registration/updates require a trusted, single-use OwnerAuthorizationToken (NEW-01).
 * - Approved manifests are deep-frozen and hash-verified via timingSafeEqual (NEW-02).
 * - Child environment uses an independent, non-overridable secret denylist (NEW-03).
 * - Production API exposes zero test hooks, failure-injection flags, or helper overrides.
 */

const SECRET_ENV_DENYLIST_PATTERNS: readonly RegExp[] = [
  /^GOV_/i,
  /API_?KEY/i,
  /SECRET/i,
  /TOKEN/i,
  /PASSWORD/i,
  /PASSWD/i,
  /^PWD$/i,
  /CREDENTIAL/i,
  /PRIVATE_?KEY/i,
  /ACCESS_?KEY/i,
  /AUTH_?HEADER/i,
  /^AUTHORIZATION$/i,
  /BEARER/i,
  /COOKIE/i,
  /SESSION_?ID/i,
  /CONNECTION_?STRING/i,
  /(?:^|_)DSN$/i,
  /CERT_?KEY/i,
  /SIGNING_?KEY/i,
  /ENCRYPTION_?KEY/i,
  /DPAPI/i,
];

/**
 * Independent, non-overridable denylist for Governance and credential environment variables.
 * Denylist precedence: always overrides `manifest.envAllowlist`; parent environment is never inherited.
 */
export function isDeniedSecretEnvKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return true;
  return SECRET_ENV_DENYLIST_PATTERNS.some((re) => re.test(trimmed));
}

export function buildSanitizedChildEnv(
  allowlist: readonly string[],
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const key of allowlist) {
    if (isDeniedSecretEnvKey(key)) continue;
    const val = sourceEnv[key];
    if (val !== undefined) {
      sanitized[key] = val;
    }
  }
  return sanitized;
}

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
  stdoutBytes?: number;
  stderrBytes?: number;
}

function freezeManifestCopy(manifest: ValidationManifest): Readonly<ValidationManifest> {
  return Object.freeze({
    profileId: manifest.profileId,
    profileVersion: manifest.profileVersion,
    executable: manifest.executable,
    args: Object.freeze([...manifest.args]) as unknown as string[],
    cwd: manifest.cwd,
    envAllowlist: Object.freeze([...manifest.envAllowlist]) as unknown as string[],
    timeoutMs: manifest.timeoutMs,
    maxOutputBytes: manifest.maxOutputBytes,
    manifestHash: manifest.manifestHash,
  });
}

export class ValidationProfileRegistry {
  readonly #manifests = new Map<string, Readonly<ValidationManifest>>();
  readonly #approvedHashes = new Map<string, string>();
  readonly #auditStore: AuditAndEvidenceStore | null;
  readonly #approvalChannel: OwnerApprovalChannel = new DisabledOwnerApprovalChannel();
  readonly redactor: SecretRedactor;

  constructor(redactor?: SecretRedactor, auditStore?: AuditAndEvidenceStore) {
    if (redactor !== undefined && !(redactor instanceof SecretRedactor)) {
      throw new Error('INVALID_REDACTOR');
    }
    this.redactor = redactor ?? new SecretRedactor();
    this.#auditStore = auditStore ?? null;
    Object.freeze(this);
  }

  registerApprovedManifest(
    manifest: ValidationManifest,
    authToken: OwnerAuthorizationToken,
    options?: { nowMs?: number; sessionId?: string },
  ): void {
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
    if (expected !== manifest.manifestHash.toLowerCase()) {
      throw new Error(`MANIFEST_HASH_MISMATCH_ON_REGISTER: ${manifest.profileId}`);
    }

    const exists = this.#manifests.has(manifest.profileId);
    const scope = exists ? 'VALIDATION_PROFILE_UPDATE' : 'VALIDATION_PROFILE_REGISTER';
    const approvalChannel = this.#approvalChannel;
    let expiresAtMs: number;
    try {
      expiresAtMs = trustedApply(verifyApprovalTrusted, approvalChannel, [
        authToken,
        {
          scope,
          targetId: manifest.profileId,
          sessionId: options?.sessionId,
          nowMs: options?.nowMs,
        },
      ]);
    } catch (err) {
      if (this.#auditStore) {
        trustedApply(appendAuditTrusted, this.#auditStore, [
          {
            correlationId: `profile_${manifest.profileId}`,
            actor: 'validation-registry',
            role: 'SYSTEM',
            eventType: 'OWNER_APPROVAL_DENIED',
            decision: 'DENY',
            outcome: err instanceof Error ? err.message : String(err),
            details: { scope, targetId: manifest.profileId },
          },
        ]);
      }
      throw err;
    }

    trustedApply(consumeApprovalTrusted, approvalChannel, [authToken.tokenId, expiresAtMs, options?.nowMs]);
    const normalized: ValidationManifest = {
      ...manifest,
      manifestHash: expected,
    };
    this.#manifests.set(manifest.profileId, freezeManifestCopy(normalized));
    this.#approvedHashes.set(manifest.profileId, expected);
    if (this.#auditStore) {
      trustedApply(appendAuditTrusted, this.#auditStore, [
        {
          correlationId: `profile_${manifest.profileId}`,
          actor: 'owner-channel',
          role: 'OWNER',
          eventType: 'OWNER_APPROVAL_GRANTED',
          decision: 'ALLOW',
          outcome: `${scope}:${manifest.profileId}`,
          details: { tokenId: authToken.tokenId, channelId: approvalChannel.channelId },
        },
      ]);
    }
  }

  resolveAndVerify(profileId: string): Readonly<ValidationManifest> {
    const m = this.#manifests.get(profileId);
    const approvedHash = this.#approvedHashes.get(profileId);
    if (!m || !approvedHash) {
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
    const recomputedBuf = Buffer.from(recomputed, 'hex');
    const approvedBuf = Buffer.from(approvedHash, 'hex');
    const storedBuf = Buffer.from(m.manifestHash, 'hex');
    if (
      recomputedBuf.length !== approvedBuf.length ||
      storedBuf.length !== approvedBuf.length ||
      !crypto.timingSafeEqual(recomputedBuf, approvedBuf) ||
      !crypto.timingSafeEqual(storedBuf, approvedBuf)
    ) {
      throw new Error(`MANIFEST_TAMPERED: ${profileId}`);
    }
    return freezeManifestCopy(m);
  }
}

const resolveAndVerifyTrusted = ValidationProfileRegistry.prototype.resolveAndVerify;

Object.freeze(ValidationProfileRegistry.prototype);
Object.freeze(ValidationProfileRegistry);

function quoteWinArg(arg: string): string {
  if (arg.length > 0 && !/[\s"\\]/.test(arg)) return arg;
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

/**
 * Module-private production Win32 Job Object execution engine.
 * Contains ZERO test fail modes, ZERO helper overrides, and ZERO PID-log hooks.
 * Only reachable through `runBoundedValidationProfile(registry, profileId)` after
 * `ValidationProfileRegistry.resolveAndVerify()`.
 */
function prepareVerifiedManifestExecution(
  manifest: Readonly<ValidationManifest>,
): { psScript: string; payload: string } {
  const sanitizedEnv = withSafeChildEnv(buildSanitizedChildEnv(manifest.envAllowlist, process.env));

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

      public uint Resume() {
        uint prev = GovJobRunner.ResumeThread(ThreadHandle);
        if (prev == 0xFFFFFFFFu) {
          int err = Marshal.GetLastWin32Error();
          throw new InvalidOperationException("PROCESS_RESUME_FAILED: err=" + err);
        }
        return prev;
      }

      public string CloseHandlesDetailed() {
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
          if (!pClosed) errs.Add("PROCESS_HANDLE_CLOSE_FAILED(err=" + pErr + ")");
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

      private static bool CloseOwnedPipeWithRetry(ref IntPtr handle, string name, List<string> released, List<string> unresolved) {
        if (handle == IntPtr.Zero) return true;
        bool ok1 = CloseHandle(handle);
        int err1 = ok1 ? 0 : Marshal.GetLastWin32Error();
        if (ok1) {
          handle = IntPtr.Zero;
          released.Add(name);
          return true;
        }
        bool ok2 = CloseHandle(handle);
        int err2 = ok2 ? 0 : Marshal.GetLastWin32Error();
        if (ok2) {
          handle = IntPtr.Zero;
          released.Add(name + "(retryOk)");
          return true;
        }
        unresolved.Add(name + "(err=" + err1 + ", retryErr=" + err2 + ", retryFailed=True)");
        return false;
      }

      private static void DisposeStreamResource(IDisposable res, string name, List<string> released, List<string> unresolved, ref int failCount) {
        if (res == null) return;
        try {
          res.Dispose();
          released.Add(name);
        } catch (Exception ex) {
          failCount++;
          unresolved.Add(name + "(" + ex.Message + ")");
        }
      }

      public static GovSuspendedProcess StartSuspended(string executable, string argumentsLine, string cwd, IDictionary envDict) {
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
          siEx.StartupInfo.dwFlags = 0x00000100;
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
          uint flags = 0x00000004u | 0x08000000u | 0x00000400u | 0x00080000u;
          if (!CreateProcessW(executable, cmdSb, IntPtr.Zero, IntPtr.Zero, true, flags, envPtr, cwd, ref siEx, out pi)) {
            int err = Marshal.GetLastWin32Error();
            throw new InvalidOperationException("CREATE_PROCESS_FAILED: err=" + err);
          }

          hProcess = pi.hProcess;
          hThread = pi.hThread;
          childPid = pi.dwProcessId;

          bool pInR = CloseOwnedPipeWithRetry(ref hInRead, "hInRead", released, unresolved);
          bool pInW = CloseOwnedPipeWithRetry(ref hInWrite, "hInWrite", released, unresolved);
          bool pOutW = CloseOwnedPipeWithRetry(ref hOutWrite, "hOutWrite", released, unresolved);
          bool pErrW = CloseOwnedPipeWithRetry(ref hErrWrite, "hErrWrite", released, unresolved);
          if (!(pInR && pInW && pOutW && pErrW)) {
            throw new InvalidOperationException("START_PIPE_CLOSE_FAILED(" + string.Join("; ", unresolved.ToArray()) + ")");
          }

          safeOut = new SafeFileHandle(hOutRead, true);
          hOutRead = IntPtr.Zero;
          outStream = new FileStream(safeOut, FileAccess.Read, 4096, false);
          safeOut = null;
          outReader = new StreamReader(outStream, Encoding.UTF8);
          outStream = null;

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
            bool termOk = TerminateProcess(hProcess, 1);
            int termErr = termOk ? 0 : Marshal.GetLastWin32Error();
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
              if (!realTClosed) {
                threadClosed = false;
                cleanupErrs.Add("THREAD_CLOSE_HANDLE_FAILED(err=" + tErr + ")");
                unresolved.Add("hThread(err=" + tErr + ")");
              } else {
                released.Add("hThread");
              }
            }

            bool procClosed = CloseHandle(hProcess);
            int pErr = procClosed ? 0 : Marshal.GetLastWin32Error();
            hProcess = IntPtr.Zero;
            if (!procClosed) {
              cleanupErrs.Add("PROCESS_HANDLE_CLOSE_FAILED(err=" + pErr + ")");
              unresolved.Add("hProcess(err=" + pErr + ")");
            } else {
              released.Add("hProcess");
            }
            bool procHandlesConfirmed = (threadClosed && procClosed);

            int streamFails = 0;
            if (outReader != null) { DisposeStreamResource(outReader, "STDOUT_STREAM_DISPOSE", released, unresolved, ref streamFails); outReader = null; }
            else if (outStream != null) { DisposeStreamResource(outStream, "STDOUT_FILESTREAM_DISPOSE", released, unresolved, ref streamFails); outStream = null; }
            else if (safeOut != null) { DisposeStreamResource(safeOut, "STDOUT_SAFEHANDLE_DISPOSE", released, unresolved, ref streamFails); safeOut = null; }
            if (errReader != null) { DisposeStreamResource(errReader, "STDERR_STREAM_DISPOSE", released, unresolved, ref streamFails); errReader = null; }
            else if (errStream != null) { DisposeStreamResource(errStream, "STDERR_FILESTREAM_DISPOSE", released, unresolved, ref streamFails); errStream = null; }
            else if (safeErr != null) { DisposeStreamResource(safeErr, "STDERR_SAFEHANDLE_DISPOSE", released, unresolved, ref streamFails); safeErr = null; }
            bool streamsConfirmed = (streamFails == 0);

            int pipeFails = 0;
            if (!CloseOwnedPipeWithRetry(ref hInRead, "hInRead", released, unresolved)) pipeFails++;
            if (!CloseOwnedPipeWithRetry(ref hInWrite, "hInWrite", released, unresolved)) pipeFails++;
            if (!CloseOwnedPipeWithRetry(ref hOutRead, "hOutRead", released, unresolved)) pipeFails++;
            if (!CloseOwnedPipeWithRetry(ref hOutWrite, "hOutWrite", released, unresolved)) pipeFails++;
            if (!CloseOwnedPipeWithRetry(ref hErrRead, "hErrRead", released, unresolved)) pipeFails++;
            if (!CloseOwnedPipeWithRetry(ref hErrWrite, "hErrWrite", released, unresolved)) pipeFails++;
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

      public static ForceTerminateResult ForceTerminatePidDetailed(int pid) {
        var r = new ForceTerminateResult();
        if (pid <= 0) return r;
        IntPtr h = OpenProcess(0x0001, false, pid);
        if (h == IntPtr.Zero) {
          r.OpenError = Marshal.GetLastWin32Error();
          return r;
        }
        r.Opened = true;
        try {
          r.Terminated = TerminateProcess(h, 1);
          if (!r.Terminated) r.TerminateError = Marshal.GetLastWin32Error();
        } finally {
          r.HandleClosed = CloseHandle(h);
          if (!r.HandleClosed) r.CloseError = Marshal.GetLastWin32Error();
        }
        return r;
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
      public static IntPtr CreateKillOnCloseJob() {
        IntPtr h = CreateJobObject(IntPtr.Zero, null);
        if (h == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = 0x00002000;
        int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        if (!SetInformationJobObject(h, 9, ref info, (uint)size)) {
          int err = Marshal.GetLastWin32Error();
          bool closed = CloseHandle(h);
          throw new InvalidOperationException("JOB_OBJECT_SET_INFO_FAILED: err=" + err + " HANDLE_CLOSED=" + closed);
        }
        return h;
      }
    }
'@
    Add-Type -TypeDefinition $code -Language CSharp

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

    function Invoke-BoundedTaskkill {
      param([int]$TargetPid, [int]$TimeoutMs = 3000)
      $taskkillExe = $env:GOV_TASKKILL_EXE
      if ([string]::IsNullOrWhiteSpace($taskkillExe) -or -not (Test-Path -LiteralPath $taskkillExe)) {
        return @{ ok = $false; error = 'TASKKILL_EXE_NOT_RESOLVED' }
      }
      $psi = New-Object System.Diagnostics.ProcessStartInfo
      $psi.FileName = $taskkillExe
      $psi.Arguments = "/PID $TargetPid /T /F"
      $psi.UseShellExecute = $false
      $psi.CreateNoWindow = $true
      $psi.RedirectStandardOutput = $true
      $psi.RedirectStandardError = $true
      $tkProc = $null
      $ok = $false
      $errMsg = $null
      try {
        $tkProc = [System.Diagnostics.Process]::Start($psi)
        $outTask = $tkProc.StandardOutput.ReadToEndAsync()
        $errTask = $tkProc.StandardError.ReadToEndAsync()
        $exited = $tkProc.WaitForExit($TimeoutMs)
        if ($exited) {
          [void]$outTask.Wait(500)
          [void]$errTask.Wait(500)
          if ($tkProc.ExitCode -eq 0) {
            $ok = $true
          } else {
            $errMsg = "TASKKILL_EXIT_$($tkProc.ExitCode)"
          }
        } else {
          $errMsg = "HELPER_TIMED_OUT($($TimeoutMs)ms)"
          try { $tkProc.Kill() } catch {}
          [void]$tkProc.WaitForExit(1500)
          if (Test-OsPidAlive -PidVal $tkProc.Id) {
            $ft = [GovJobRunner]::ForceTerminatePidDetailed($tkProc.Id)
            [void]$tkProc.WaitForExit(1500)
            if (Test-OsPidAlive -PidVal $tkProc.Id) {
              $errMsg = "$errMsg; HELPER_STILL_ALIVE(opened=$($ft.Opened), term=$($ft.Terminated))"
            }
          }
        }
      } catch {
        $errMsg = $_.Exception.Message
      } finally {
        if ($null -ne $tkProc) {
          try {
            $tkProc.Dispose()
          } catch {
            $ok = $false
            $errMsg = if ($errMsg) { "$errMsg; HELPER_DISPOSE_FAILED($($_.Exception.Message))" } else { "HELPER_DISPOSE_FAILED($($_.Exception.Message))" }
          }
        }
      }
      return @{ ok = $ok; error = $errMsg }
    }

    function Terminate-ChildFailClosed {
      param($Proc)
      $childPid = $Proc.Id
      if ($Proc.HasExited) {
        return @{ confirmed = $false; outcome = 'PROCESS_ONLY_TERMINATED'; pid = $childPid; parentExited = $true; taskkillError = 'PARENT_ALREADY_EXITED_DESCENDANTS_UNCONFIRMED'; fallbackError = $null }
      }
      $tk = Invoke-BoundedTaskkill -TargetPid $childPid -TimeoutMs 3000
      $waitOk = $Proc.WaitForExit(2000)
      $parentExited = [bool]$Proc.HasExited
      if ($tk.ok -and $waitOk -and $parentExited) {
        return @{ confirmed = $true; outcome = 'PROCESS_TREE_TERMINATED'; pid = $childPid; parentExited = $true; taskkillError = $null; fallbackError = $null }
      }
      $fallbackError = $null
      try {
        if (-not $Proc.HasExited) { $Proc.Kill() }
        $Proc.WaitForExit(2000) | Out-Null
        $parentExited = [bool]$Proc.HasExited
      } catch {
        $fallbackError = $_.Exception.Message
        try { $parentExited = [bool]$Proc.HasExited } catch { $parentExited = $false }
      }
      $outcome = if ($parentExited) { 'PROCESS_ONLY_TERMINATED' } else { 'TERMINATION_UNCONFIRMED' }
      return @{ confirmed = $false; outcome = $outcome; pid = $childPid; parentExited = $parentExited; taskkillError = $tk.error; fallbackError = $fallbackError }
    }

    $cfg = $env:GOV_JOB_CFG | ConvertFrom-Json
    $job = [IntPtr]::Zero
    $proc = $null
    $primaryError = $null
    $assignedToJob = $false
    $cleanupAttempted = $false
    try {
      $job = [GovJobRunner]::CreateKillOnCloseJob()
      if ($job -eq [IntPtr]::Zero) { throw 'JOB_OBJECT_CREATE_FAILED: null handle' }
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      $envTable = @{}
      foreach ($prop in $cfg.env.PSObject.Properties) {
        $envTable[$prop.Name] = [string]$prop.Value
      }
      $proc = [GovJobRunner]::StartSuspended($cfg.executable, [string]$cfg.argumentsLine, $cfg.cwd, $envTable)
      if (-not [GovJobRunner]::AssignProcessToJobObject($job, $proc.ProcessHandle)) {
        $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
        $cleanupAttempted = $true
        $term = Terminate-ChildFailClosed -Proc $proc
        if ($term.confirmed) {
          throw "JOB_OBJECT_ASSIGN_FAILED(err=$err) | CLEANUP_CONFIRMED(outcome=$($term.outcome), pid=$($term.pid), parentExited=$($term.parentExited))"
        } else {
          throw "JOB_OBJECT_ASSIGN_FAILED(err=$err) | FATAL_CLEANUP_FAILED(outcome=$($term.outcome), pid=$($term.pid), parentExited=$($term.parentExited), taskkillError=$($term.taskkillError), fallbackError=$($term.fallbackError))"
        }
      }
      $assignedToJob = $true
      try {
        [void]$proc.Resume()
      } catch {
        $resumeErr = $_.Exception.Message
        $cleanupAttempted = $true
        $jobTermOk = [GovJobRunner]::TerminateJobObject($job, 124)
        $waitAfterResumeFail = $proc.WaitForExit(2000)
        $osAliveAfterResumeFail = Test-OsPidAlive -PidVal $proc.Id
        if ((-not $jobTermOk) -or $osAliveAfterResumeFail) {
          $term = Terminate-ChildFailClosed -Proc $proc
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
        if (-not [GovJobRunner]::TerminateJobObject($job, 124)) {
          $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
          $cleanupAttempted = $true
          $term = Terminate-ChildFailClosed -Proc $proc
          if ($term.confirmed) {
            throw "JOB_OBJECT_TERMINATE_FAILED(err=$err) | FALLBACK_CONFIRMED(outcome=$($term.outcome), pid=$($term.pid), parentExited=$($term.parentExited))"
          } else {
            throw "JOB_OBJECT_TERMINATE_FAILED(err=$err) | FATAL_CLEANUP_FAILED(outcome=$($term.outcome), pid=$($term.pid), parentExited=$($term.parentExited), taskkillError=$($term.taskkillError), fallbackError=$($term.fallbackError))"
          }
        }
        $proc.WaitForExit(2000) | Out-Null
      }
      $sw.Stop()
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
          $term = Terminate-ChildFailClosed -Proc $proc
          $primaryError = "$primaryError | UNEXPECTED_PRE_ASSIGN_CLEANUP(confirmed=$($term.confirmed), outcome=$($term.outcome), pid=$($term.pid), parentExited=$($term.parentExited), taskkillError=$($term.taskkillError), fallbackError=$($term.fallbackError))"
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
          $procCloseErr = $proc.CloseHandlesDetailed()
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

  const payload = JSON.stringify({
    executable: manifest.executable,
    argumentsLine: manifest.args.map(quoteWinArg).join(' '),
    cwd: manifest.cwd,
    env: sanitizedEnv,
    timeoutMs: manifest.timeoutMs,
    maxOutputBytes: manifest.maxOutputBytes,
  });

  return { psScript, payload };
}

function finalizeJobRunResult(
  manifest: Readonly<ValidationManifest>,
  redactor: SecretRedactor,
  raw: string,
): JobRunResult {
  const parsed = JSON.parse(raw.trim()) as Omit<JobRunResult, 'profileId' | 'profileVersion' | 'manifestHash'>;
  return {
    profileId: manifest.profileId,
    profileVersion: manifest.profileVersion,
    manifestHash: manifest.manifestHash,
    ...parsed,
    stdout: trustedApply(redactStringTrusted, redactor, [parsed.stdout]),
    stderr: trustedApply(redactStringTrusted, redactor, [parsed.stderr]),
  };
}

function executeVerifiedManifestProduction(
  manifest: Readonly<ValidationManifest>,
  redactor: SecretRedactor,
): JobRunResult {
  const { psScript, payload } = prepareVerifiedManifestExecution(manifest);
  const raw = execFileSync(
    resolveSystemExecutable('powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', '-'],
    {
      input: psScript + '\n',
      encoding: 'utf8',
      env: withSafeChildEnv({
        ...process.env,
        GOV_JOB_CFG: payload,
        GOV_TASKKILL_EXE: resolveSystemExecutable('taskkill.exe'),
      }),
      windowsHide: true,
    },
  );
  return finalizeJobRunResult(manifest, redactor, raw);
}

function execFilePowerShellAsync(psScript: string, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      resolveSystemExecutable('powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', '-'],
      {
        encoding: 'utf8',
        env: withSafeChildEnv(env),
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
      },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(stdout);
      },
    );
    if (child.stdin) {
      child.stdin.end(psScript + '\n');
    }
  });
}

async function executeVerifiedManifestProductionAsync(
  manifest: Readonly<ValidationManifest>,
  redactor: SecretRedactor,
): Promise<JobRunResult> {
  const { psScript, payload } = prepareVerifiedManifestExecution(manifest);
  const raw = await execFilePowerShellAsync(psScript, {
    ...process.env,
    GOV_JOB_CFG: payload,
    GOV_TASKKILL_EXE: resolveSystemExecutable('taskkill.exe'),
  });
  return finalizeJobRunResult(manifest, redactor, raw);
}

export function runBoundedValidationProfile(
  registry: ValidationProfileRegistry,
  profileId: string,
): JobRunResult {
  if (
    !(registry instanceof ValidationProfileRegistry) ||
    trustedGetPrototypeOf(registry) !== ValidationProfileRegistry.prototype
  ) {
    throw new Error('INVALID_VALIDATION_REGISTRY');
  }
  const manifest = trustedApply(resolveAndVerifyTrusted, registry, [profileId]);
  return executeVerifiedManifestProduction(manifest, registry.redactor);
}

function verifyDiskValidationManifest(dataDir: string, profileId: string): Readonly<ValidationManifest> {
  if (!/^[A-Za-z0-9_.-]+$/.test(profileId)) {
    throw new Error(`INVALID_PROFILE_ID: ${profileId}`);
  }
  const resolvedDir = path.resolve(dataDir);
  const hmacKeyPath = path.join(resolvedDir, 'secrets', 'owner-approval-hmac.dpapi.json');
  if (!fs.existsSync(hmacKeyPath)) {
    throw new Error('OWNER_APPROVAL_KEY_NOT_FOUND');
  }
  const keyHex = readSecretDpapiFile(hmacKeyPath).trim();
  if (!/^[0-9a-f]{64}$/i.test(keyHex)) {
    throw new Error('OWNER_APPROVAL_KEY_INVALID');
  }

  const profilePath = path.join(resolvedDir, 'approvals', 'profiles', `${profileId}.json`);
  if (!fs.existsSync(profilePath)) {
    throw new Error(`UNKNOWN_VALIDATION_PROFILE: ${profileId}`);
  }
  const raw = JSON.parse(fs.readFileSync(profilePath, 'utf8')) as {
    schema?: string;
    kind?: string;
    manifest?: ValidationManifest;
    approvedAtUtc?: string;
    hmacHex?: string;
  } | null;
  if (
    !raw ||
    raw.schema !== 'governance.owner-approval.v1' ||
    raw.kind !== 'VALIDATION_PROFILE' ||
    !raw.manifest ||
    raw.manifest.profileId !== profileId ||
    typeof raw.approvedAtUtc !== 'string' ||
    typeof raw.hmacHex !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(raw.hmacHex)
  ) {
    throw new Error(`OWNER_APPROVAL_MALFORMED: profile:${profileId}`);
  }

  const payloadBytes = Buffer.from(
    JSON.stringify({
      schema: raw.schema,
      kind: raw.kind,
      manifest: raw.manifest,
      approvedAtUtc: raw.approvedAtUtc,
    }),
    'utf8',
  );
  const expectedHmac = crypto.createHmac('sha256', Buffer.from(keyHex, 'hex')).update(payloadBytes).digest();
  const actualHmac = Buffer.from(raw.hmacHex.toLowerCase(), 'hex');
  if (expectedHmac.length !== actualHmac.length || !crypto.timingSafeEqual(expectedHmac, actualHmac)) {
    throw new Error(`OWNER_APPROVAL_HMAC_INVALID: profile:${profileId}`);
  }

  const m = raw.manifest;
  for (const envKey of m.envAllowlist) {
    if (isDeniedSecretEnvKey(envKey)) {
      throw new Error(`SECRET_ENV_KEY_DENIED: ${envKey}`);
    }
  }
  const expectedHash = computeManifestHash({
    profileId: m.profileId,
    profileVersion: m.profileVersion,
    executable: m.executable,
    args: m.args,
    cwd: m.cwd,
    envAllowlist: m.envAllowlist,
    timeoutMs: m.timeoutMs,
    maxOutputBytes: m.maxOutputBytes,
  });
  if (
    typeof m.manifestHash !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(m.manifestHash) ||
    !crypto.timingSafeEqual(Buffer.from(expectedHash, 'hex'), Buffer.from(m.manifestHash.toLowerCase(), 'hex'))
  ) {
    throw new Error(`MANIFEST_TAMPERED: ${profileId}`);
  }

  return freezeManifestCopy(m);
}

/**
 * Executes an Owner-approved validation profile persisted on disk (T14).
 * Reads the DPAPI-protected HMAC key and verifies both HMAC-SHA256 and manifestHash
 * via timingSafeEqual before invoking the Job Object execution engine.
 */
export function runVerifiedDiskValidationProfile(
  dataDir: string,
  profileId: string,
): JobRunResult {
  const m = verifyDiskValidationManifest(dataDir, profileId);
  return executeVerifiedManifestProduction(m, new SecretRedactor());
}

/**
 * Async non-blocking variant of runVerifiedDiskValidationProfile (T15R).
 */
export async function runVerifiedDiskValidationProfileAsync(
  dataDir: string,
  profileId: string,
): Promise<JobRunResult> {
  const m = verifyDiskValidationManifest(dataDir, profileId);
  return executeVerifiedManifestProductionAsync(m, new SecretRedactor());
}
