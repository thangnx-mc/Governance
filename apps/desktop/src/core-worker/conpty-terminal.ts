import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AuditAndEvidenceStore,
  buildSanitizedChildEnv,
  resolveConfinedPath,
  resolveSystemExecutable,
  SecretRedactor,
  withSafeChildEnv,
} from '@governance/core';
import type { TerminalPushEvent, TerminalSessionSummary } from '../shared/ipc-schema.ts';
import type { DesktopStore } from './desktop-store.ts';

interface TerminalSessionInternal {
  readonly terminalId: string;
  readonly projectId: string;
  readonly cwd: string;
  readonly helperChild: ChildProcess;
  readonly pid: number;
  readonly jobAssignedBeforeResume: boolean;
  readonly isProcessInJob: boolean;
  status: 'RUNNING' | 'EXITED';
  exitCode: number | null;
  closedAudited: boolean;
}

const SAFE_TERMINAL_ENV = ['PATH', 'SystemRoot', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP'];

const CONPTY_HOST_PS = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -Language CSharp -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public static class GovConPtyHost {
  [StructLayout(LayoutKind.Sequential)]
  public struct COORD { public short X; public short Y; }

  [StructLayout(LayoutKind.Sequential)]
  public struct SECURITY_ATTRIBUTES {
    public int nLength;
    public IntPtr lpSecurityDescriptor;
    public bool bInheritHandle;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct STARTUPINFOEX {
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
    public IntPtr lpAttributeList;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION {
    public IntPtr hProcess;
    public IntPtr hThread;
    public int dwProcessId;
    public int dwThreadId;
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

  const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
  const uint CREATE_SUSPENDED = 0x00000004;
  const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
  const int JobObjectExtendedLimitInformation = 9;
  static readonly IntPtr PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = new IntPtr(0x00020016);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CreatePipe(out IntPtr hReadPipe, out IntPtr hWritePipe, ref SECURITY_ATTRIBUTES lpPipeAttributes, uint nSize);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern int CreatePseudoConsole(COORD size, IntPtr hInput, IntPtr hOutput, uint dwFlags, out IntPtr phPC);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern int ResizePseudoConsole(IntPtr hPC, COORD size);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern void ClosePseudoConsole(IntPtr hPC);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool InitializeProcThreadAttributeList(IntPtr lpAttributeList, int dwAttributeCount, int dwFlags, ref IntPtr lpSize);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool UpdateProcThreadAttribute(IntPtr lpAttributeList, uint dwFlags, IntPtr Attribute, IntPtr lpValue, IntPtr cbSize, IntPtr lpPreviousValue, IntPtr lpReturnSize);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern void DeleteProcThreadAttributeList(IntPtr lpAttributeList);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessW(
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

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo, int cbJobObjectInfoLength);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool IsProcessInJob(IntPtr ProcessHandle, IntPtr JobHandle, out bool Result);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint ResumeThread(IntPtr hThread);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr hObject);

  public static IntPtr HInputWrite = IntPtr.Zero;
  public static IntPtr HOutputRead = IntPtr.Zero;
  public static IntPtr HPC = IntPtr.Zero;
  public static IntPtr HJob = IntPtr.Zero;
  public static IntPtr HProcess = IntPtr.Zero;
  public static IntPtr HThread = IntPtr.Zero;
  public static int ChildPid = 0;

  public static void Start(string appPath, string commandLine, string cwd, short cols, short rows) {
    SECURITY_ATTRIBUTES sa = new SECURITY_ATTRIBUTES();
    sa.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
    sa.bInheritHandle = false;

    IntPtr hInRead = IntPtr.Zero, hInWrite = IntPtr.Zero;
    IntPtr hOutRead = IntPtr.Zero, hOutWrite = IntPtr.Zero;
    if (!CreatePipe(out hInRead, out hInWrite, ref sa, 0)) throw new Exception("CREATE_IN_PIPE_FAILED");
    if (!CreatePipe(out hOutRead, out hOutWrite, ref sa, 0)) throw new Exception("CREATE_OUT_PIPE_FAILED");

    COORD size = new COORD { X = cols, Y = rows };
    int hr = CreatePseudoConsole(size, hInRead, hOutWrite, 0, out HPC);
    CloseHandle(hInRead);
    CloseHandle(hOutWrite);
    if (hr != 0) throw new Exception("CREATE_PSEUDOCONSOLE_FAILED:" + hr);

    HInputWrite = hInWrite;
    HOutputRead = hOutRead;

    HJob = CreateJobObjectW(IntPtr.Zero, null);
    if (HJob == IntPtr.Zero) throw new Exception("CREATE_JOB_FAILED:" + Marshal.GetLastWin32Error());

    var jeli = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
    jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!SetInformationJobObject(HJob, JobObjectExtendedLimitInformation, ref jeli, Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)))) {
      throw new Exception("SET_JOB_INFO_FAILED:" + Marshal.GetLastWin32Error());
    }

    IntPtr attrSize = IntPtr.Zero;
    InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref attrSize);
    IntPtr attrList = Marshal.AllocHGlobal(attrSize);
    try {
      if (!InitializeProcThreadAttributeList(attrList, 1, 0, ref attrSize)) {
        throw new Exception("INIT_ATTR_LIST_FAILED:" + Marshal.GetLastWin32Error());
      }
      if (!UpdateProcThreadAttribute(attrList, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, HPC, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero)) {
        throw new Exception("UPDATE_ATTR_FAILED:" + Marshal.GetLastWin32Error());
      }

      var si = new STARTUPINFOEX();
      si.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
      si.dwFlags = 0x00000100; // STARTF_USESTDHANDLES with null handles prevents inheriting invalid parent pipe numbers
      si.hStdInput = IntPtr.Zero;
      si.hStdOutput = IntPtr.Zero;
      si.hStdError = IntPtr.Zero;
      si.lpAttributeList = attrList;

      PROCESS_INFORMATION pi;
      var cmd = new StringBuilder(commandLine);
      bool ok = CreateProcessW(appPath, cmd, IntPtr.Zero, IntPtr.Zero, false, EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED, IntPtr.Zero, cwd, ref si, out pi);
      if (!ok) {
        throw new Exception("CREATE_PROCESS_FAILED:" + Marshal.GetLastWin32Error());
      }

      HProcess = pi.hProcess;
      HThread = pi.hThread;
      ChildPid = pi.dwProcessId;

      if (!AssignProcessToJobObject(HJob, HProcess)) {
        int err = Marshal.GetLastWin32Error();
        TerminateProcess(HProcess, 1);
        throw new Exception("ASSIGN_JOB_FAILED:" + err);
      }

      bool inJob = false;
      if (!IsProcessInJob(HProcess, HJob, out inJob) || !inJob) {
        TerminateProcess(HProcess, 1);
        throw new Exception("IS_PROCESS_IN_JOB_FAILED");
      }

      if (ResumeThread(HThread) == 0xFFFFFFFF) {
        int err = Marshal.GetLastWin32Error();
        TerminateJobObject(HJob, 1);
        throw new Exception("RESUME_THREAD_FAILED:" + err);
      }
    } finally {
      DeleteProcThreadAttributeList(attrList);
      Marshal.FreeHGlobal(attrList);
    }
  }

  public static void Resize(short cols, short rows) {
    if (HPC != IntPtr.Zero) {
      ResizePseudoConsole(HPC, new COORD { X = cols, Y = rows });
    }
  }

  public static void Run() {
    var outHandle = new SafeFileHandle(HOutputRead, false);
    var outStream = new FileStream(outHandle, FileAccess.Read);
    var inHandle = new SafeFileHandle(HInputWrite, false);
    var inStream = new FileStream(inHandle, FileAccess.Write);
    var outLock = new object();

    var startJson = "{\"__gov_conpty\":\"started\",\"pid\":" + ChildPid + ",\"jobAssignedBeforeResume\":true,\"isProcessInJob\":true}";
    lock (outLock) {
      Console.Out.WriteLine(startJson);
      Console.Out.Flush();
    }

    var readerThread = new Thread(() => {
      byte[] buf = new byte[4096];
      while (true) {
        try {
          int n = outStream.Read(buf, 0, buf.Length);
          if (n <= 0) break;
          byte[] slice = new byte[n];
          Array.Copy(buf, 0, slice, 0, n);
          string b64 = Convert.ToBase64String(slice);
          string line = "{\"__gov_conpty\":\"output\",\"data\":\"" + b64 + "\"}";
          lock (outLock) {
            Console.Out.WriteLine(line);
            Console.Out.Flush();
          }
        } catch {
          break;
        }
      }
    });
    readerThread.IsBackground = true;
    readerThread.Start();

    var stdinThread = new Thread(() => {
      using (var stdinReader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8)) {
        while (true) {
          string line = stdinReader.ReadLine();
          if (line == null) {
            CloseAll();
            break;
          }
          try {
            if (line.StartsWith("W:")) {
              byte[] bytes = Convert.FromBase64String(line.Substring(2));
              inStream.Write(bytes, 0, bytes.Length);
              inStream.Flush();
            } else if (line.StartsWith("R:")) {
              string[] parts = line.Substring(2).Split(',');
              if (parts.Length == 2) {
                Resize(short.Parse(parts[0]), short.Parse(parts[1]));
              }
            } else if (line == "C") {
              CloseAll();
              break;
            }
          } catch (Exception ex) {
            lock (outLock) {
              Console.Out.WriteLine("{\"__gov_conpty\":\"stdin_error\",\"msg\":\"" + ex.Message.Replace("\"", "'") + "\"}");
              Console.Out.Flush();
            }
          }
        }
      }
    });
    stdinThread.IsBackground = true;
    stdinThread.Start();

    WaitForSingleObject(HProcess, 0xFFFFFFFFu);
    uint exitCode = 0;
    GetExitCodeProcess(HProcess, out exitCode);
    if (HPC != IntPtr.Zero) {
      ClosePseudoConsole(HPC);
      HPC = IntPtr.Zero;
    }
    try { readerThread.Join(2000); } catch {}
    CloseAll();

    string exitJson = "{\"__gov_conpty\":\"exited\",\"exitCode\":" + ((int)exitCode) + "}";
    lock (outLock) {
      Console.Out.WriteLine(exitJson);
      Console.Out.Flush();
    }
  }

  public static void CloseAll() {
    if (HJob != IntPtr.Zero) {
      TerminateJobObject(HJob, 1);
    }
    if (HPC != IntPtr.Zero) {
      ClosePseudoConsole(HPC);
      HPC = IntPtr.Zero;
    }
    if (HInputWrite != IntPtr.Zero) { CloseHandle(HInputWrite); HInputWrite = IntPtr.Zero; }
    if (HOutputRead != IntPtr.Zero) { CloseHandle(HOutputRead); HOutputRead = IntPtr.Zero; }
    if (HThread != IntPtr.Zero) { CloseHandle(HThread); HThread = IntPtr.Zero; }
    if (HProcess != IntPtr.Zero) { CloseHandle(HProcess); HProcess = IntPtr.Zero; }
    if (HJob != IntPtr.Zero) { CloseHandle(HJob); HJob = IntPtr.Zero; }
  }
}
"@

$cols = [int16]$env:GOV_PTY_COLS
$rows = [int16]$env:GOV_PTY_ROWS
$cwd = $env:GOV_PTY_CWD
$cmdExe = $env:GOV_PTY_CMD_EXE
if ([string]::IsNullOrWhiteSpace($cmdExe) -or -not (Test-Path -LiteralPath $cmdExe)) {
  throw 'GOV_PTY_CMD_EXE_NOT_RESOLVED'
}
[GovConPtyHost]::Start($cmdExe, ('"' + $cmdExe + '"'), $cwd, $cols, $rows)
[GovConPtyHost]::Run()
`;

function killPidTree(pid: number): void {
  if (process.platform === 'win32') {
    try {
      execFileSync(resolveSystemExecutable('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        env: withSafeChildEnv(process.env),
      });
    } catch {
      // ignore if already dead
    }
  }
}

/**
 * Interactive ConPTY terminal supervisor with zero-race Job Object containment (T41/T41R).
 * Spawns child suspended, assigns to KILL_ON_JOB_CLOSE Job Object, verifies IsProcessInJob, then resumes.
 */
export class TerminalManager {
  readonly #store: DesktopStore;
  readonly #redactor = new SecretRedactor();
  readonly #audit: AuditAndEvidenceStore;
  readonly #isKillSwitchActive: () => boolean;
  readonly #sessions = new Map<string, TerminalSessionInternal>();
  readonly #hostScriptPath: string;

  constructor(
    store: DesktopStore,
    options?: {
      isKillSwitchActive?: () => boolean;
      audit?: AuditAndEvidenceStore;
    },
  ) {
    this.#store = store;
    this.#audit = options?.audit ?? new AuditAndEvidenceStore(store.dataDir, this.#redactor);
    this.#isKillSwitchActive = options?.isKillSwitchActive ?? (() => false);
    this.#hostScriptPath = path.join(store.dataDir, 'conpty-host.ps1');
    fs.writeFileSync(this.#hostScriptPath, CONPTY_HOST_PS, 'utf8');
  }

  recordDenied(input: { operation: string; projectId?: string; terminalId?: string; reason: string }): void {
    this.#audit.appendAudit({
      correlationId: `term_deny_${crypto.randomUUID()}`,
      actor: 'OWNER',
      role: 'OWNER',
      eventType: 'TERMINAL_DENIED',
      decision: 'DENY',
      outcome: input.reason,
      details: {
        operation: input.operation,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.terminalId ? { terminalId: input.terminalId } : {}),
      },
    });
  }

  #auditClosedOnce(session: TerminalSessionInternal, reason: string): void {
    if (session.closedAudited) return;
    session.closedAudited = true;
    this.#audit.appendAudit({
      correlationId: session.terminalId,
      actor: 'OWNER',
      role: 'OWNER',
      eventType: 'TERMINAL_CLOSED',
      decision: 'ALLOW',
      outcome: reason,
      details: {
        terminalId: session.terminalId,
        projectId: session.projectId,
        pid: session.pid,
        exitCode: session.exitCode,
      },
    });
  }

  listTerminals(): TerminalSessionSummary[] {
    return Array.from(this.#sessions.values()).map((s) => ({
      terminalId: s.terminalId,
      projectId: s.projectId,
      cwd: s.cwd,
      pid: s.pid,
      jobAssignedBeforeResume: s.jobAssignedBeforeResume,
      isProcessInJob: s.isProcessInJob,
      status: s.status,
      exitCode: s.exitCode,
    }));
  }

  async createTerminal(
    input: { projectId: string; cwdRelative?: string; cols: number; rows: number },
    emitEvent: (ev: TerminalPushEvent) => void,
  ): Promise<TerminalSessionSummary> {
    if (this.#isKillSwitchActive()) {
      this.recordDenied({ operation: 'create', projectId: input.projectId, reason: 'KILL_SWITCH_ACTIVE' });
      throw new Error('KILL_SWITCH_ACTIVE: Terminal creation blocked while Kill Switch is active');
    }
    const project = this.#store.getProjectById(input.projectId);
    if (!project) {
      this.recordDenied({ operation: 'create', projectId: input.projectId, reason: 'PROJECT_NOT_FOUND' });
      throw new Error(`PROJECT_NOT_FOUND: ${input.projectId}`);
    }
    const canonicalRoot = fs.realpathSync(project.canonicalPath);
    let cwd: string;
    try {
      cwd = input.cwdRelative?.trim()
        ? resolveConfinedPath(input.cwdRelative, { canonicalRootPath: canonicalRoot, mustExist: true })
        : canonicalRoot;
    } catch (err) {
      this.recordDenied({
        operation: 'create',
        projectId: input.projectId,
        reason: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }

    const terminalId = `term_${crypto.randomUUID()}`;
    const cmdExePath = resolveSystemExecutable('cmd.exe');
    const psExePath = resolveSystemExecutable('powershell.exe');
    const env = withSafeChildEnv({
      ...buildSanitizedChildEnv(SAFE_TERMINAL_ENV),
      GOV_PTY_CMD_EXE: cmdExePath,
      GOV_PTY_CWD: cwd,
      GOV_PTY_COLS: String(input.cols),
      GOV_PTY_ROWS: String(input.rows),
    });

    const helperChild = spawn(
      psExePath,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.#hostScriptPath],
      {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );

    return new Promise<TerminalSessionSummary>((resolve, reject) => {
      let resolved = false;
      let stdoutBuf = '';
      let stderrBuf = '';

      const timeout = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          if (helperChild.pid) killPidTree(helperChild.pid);
          this.recordDenied({ operation: 'create', projectId: input.projectId, reason: 'CONPTY_START_TIMEOUT' });
          reject(new Error('CONPTY_START_TIMEOUT'));
        }
      }, 20_000);

      helperChild.stderr?.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8');
      });

      helperChild.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8');
        let idx: number;
        while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (!line) continue;
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (msg.__gov_conpty === 'started' && !resolved) {
            resolved = true;
            clearTimeout(timeout);
            const session: TerminalSessionInternal = {
              terminalId,
              projectId: input.projectId,
              cwd,
              helperChild,
              pid: Number(msg.pid),
              jobAssignedBeforeResume: Boolean(msg.jobAssignedBeforeResume),
              isProcessInJob: Boolean(msg.isProcessInJob),
              status: 'RUNNING',
              exitCode: null,
              closedAudited: false,
            };
            this.#sessions.set(terminalId, session);
            this.#audit.appendAudit({
              correlationId: terminalId,
              actor: 'OWNER',
              role: 'OWNER',
              eventType: 'TERMINAL_OPENED',
              decision: 'ALLOW',
              outcome: 'OPENED',
              details: {
                terminalId,
                projectId: session.projectId,
                cwd: session.cwd,
                pid: session.pid,
                executable: cmdExePath,
              },
            });
            resolve({
              terminalId,
              projectId: session.projectId,
              cwd: session.cwd,
              pid: session.pid,
              jobAssignedBeforeResume: session.jobAssignedBeforeResume,
              isProcessInJob: session.isProcessInJob,
              status: session.status,
              exitCode: session.exitCode,
            });
          } else if (msg.__gov_conpty === 'output' && typeof msg.data === 'string') {
            const text = Buffer.from(msg.data, 'base64').toString('utf8');
            emitEvent({
              terminalId,
              eventType: 'OUTPUT',
              data: this.#redactor.redactString(text),
            });
          } else if (msg.__gov_conpty === 'stdin_error') {
            emitEvent({ terminalId, eventType: 'OUTPUT', data: `[STDIN_ERROR: ${String(msg.msg)}]\n` });
          } else if (msg.__gov_conpty === 'exited') {
            const s = this.#sessions.get(terminalId);
            const code = typeof msg.exitCode === 'number' ? msg.exitCode : null;
            if (s) {
              s.status = 'EXITED';
              s.exitCode = code;
              this.#auditClosedOnce(s, 'EXITED');
            }
            emitEvent({
              terminalId,
              eventType: 'EXITED',
              exitCode: code,
            });
          }
        }
      });

      helperChild.on('error', (err) => {
        clearTimeout(timeout);
        if (!resolved) {
          resolved = true;
          this.recordDenied({
            operation: 'create',
            projectId: input.projectId,
            reason: err instanceof Error ? err.message : String(err),
          });
          reject(err);
        }
      });

      helperChild.on('close', (code) => {
        clearTimeout(timeout);
        if (!resolved) {
          resolved = true;
          this.recordDenied({
            operation: 'create',
            projectId: input.projectId,
            reason: `CONPTY_EXITED_BEFORE_START: code=${String(code)}`,
          });
          reject(new Error(`CONPTY_EXITED_BEFORE_START: code=${String(code)} ${stderrBuf}`));
          return;
        }
        const s = this.#sessions.get(terminalId);
        if (s && s.status !== 'EXITED') {
          s.status = 'EXITED';
          s.exitCode = code;
          this.#auditClosedOnce(s, 'CLOSED');
          emitEvent({ terminalId, eventType: 'EXITED', exitCode: code });
        }
      });
    });
  }

  write(terminalId: string, data: string): { ok: true } {
    if (this.#isKillSwitchActive()) {
      this.recordDenied({ operation: 'write', terminalId, reason: 'KILL_SWITCH_ACTIVE' });
      throw new Error('KILL_SWITCH_ACTIVE: Terminal write blocked while Kill Switch is active');
    }
    const s = this.#sessions.get(terminalId);
    if (!s || s.status !== 'RUNNING') {
      throw new Error(`TERMINAL_NOT_RUNNING: ${terminalId}`);
    }
    const payload = `W:${Buffer.from(data, 'utf8').toString('base64')}`;
    s.helperChild.stdin?.write(`${payload}\n`);
    return { ok: true };
  }

  resize(terminalId: string, cols: number, rows: number): { ok: true } {
    const s = this.#sessions.get(terminalId);
    if (!s || s.status !== 'RUNNING') {
      throw new Error(`TERMINAL_NOT_RUNNING: ${terminalId}`);
    }
    s.helperChild.stdin?.write(`R:${cols},${rows}\n`);
    return { ok: true };
  }

  close(terminalId: string): { ok: true } {
    const s = this.#sessions.get(terminalId);
    if (!s) return { ok: true };
    try {
      s.helperChild.stdin?.write('C\n');
    } catch {
      // ignore
    }
    if (s.pid > 0) killPidTree(s.pid);
    if (s.helperChild.pid) killPidTree(s.helperChild.pid);
    s.status = 'EXITED';
    this.#auditClosedOnce(s, 'CLOSED');
    return { ok: true };
  }

  closeAll(): void {
    for (const id of this.#sessions.keys()) {
      this.close(id);
    }
  }
}
