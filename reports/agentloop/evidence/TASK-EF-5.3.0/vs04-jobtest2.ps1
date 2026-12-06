$code = @"
using System;
using System.Runtime.InteropServices;

public class JobHelper2 {
  [StructLayout(LayoutKind.Sequential)]
  public struct STARTUPINFO {
    public int cb;
    public string lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2;
    public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION {
    public IntPtr hProcess, hThread;
    public int dwProcessId, dwThreadId;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
    public int LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
    public int ActiveProcessLimit;
    public UIntPtr Affinity;
    public int PriorityClass, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct IO_COUNTERS {
    public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
    public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
    public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct JOBOBJECT_BASIC_PROCESS_ID_LIST {
    public int NumberOfAssignedProcesses;
    public int NumberOfProcessIdsInList;
    [MarshalAs(UnmanagedType.ByValArray, SizeConst = 16)]
    public UIntPtr[] ProcessIdList;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo, int cbJobObjectInfoLength);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool QueryInformationJobObject(IntPtr hJob, int JobObjectInfoClass, ref JOBOBJECT_BASIC_PROCESS_ID_LIST lpJobObjectInfo, int cbJobObjectInfoLength, out int lpReturnLength);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CreateProcessW(string lpApplicationName, string lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, int dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern int ResumeThread(IntPtr hThread);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr hObject);
}
"@
Add-Type -TypeDefinition $code -Language CSharp

$jobName = "Local\GovSpikeJob2-" + ([guid]::NewGuid().ToString('N').Substring(0,8))
$hJob = [JobHelper2]::CreateJobObjectW([IntPtr]::Zero, $jobName)
$ext = New-Object JobHelper2+JOBOBJECT_EXTENDED_LIMIT_INFORMATION
$ext.BasicLimitInformation.LimitFlags = 0x2000
$sz = [Runtime.InteropServices.Marshal]::SizeOf($ext)
$setOk = [JobHelper2]::SetInformationJobObject($hJob, 9, [ref]$ext, $sz)

$si = New-Object JobHelper2+STARTUPINFO
$si.cb = [Runtime.InteropServices.Marshal]::SizeOf($si)
$pi = New-Object JobHelper2+PROCESS_INFORMATION
$nodeExe = (Get-Command node).Source
$cmdLine = "`"$nodeExe`" -e `"const {spawn}=require('child_process'); spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'}); setTimeout(()=>{},60000);`""
$cpOk = [JobHelper2]::CreateProcessW($nodeExe, $cmdLine, [IntPtr]::Zero, [IntPtr]::Zero, $false, 0x00000004, [IntPtr]::Zero, $env:TEMP, [ref]$si, [ref]$pi)
$assignOk = [JobHelper2]::AssignProcessToJobObject($hJob, $pi.hProcess)
$res = [JobHelper2]::ResumeThread($pi.hThread)
Start-Sleep -Milliseconds 700

$pidList = New-Object JobHelper2+JOBOBJECT_BASIC_PROCESS_ID_LIST
$retLen = 0
[JobHelper2]::QueryInformationJobObject($hJob, 3, [ref]$pidList, [Runtime.InteropServices.Marshal]::SizeOf($pidList), [ref]$retLen) | Out-Null
$pids = @()
for ($i = 0; $i -lt $pidList.NumberOfProcessIdsInList; $i++) { $pids += [int]$pidList.ProcessIdList[$i].ToUInt32() }

$termOk = [JobHelper2]::TerminateJobObject($hJob, 1)
Start-Sleep -Milliseconds 300
$pidListAfter = New-Object JobHelper2+JOBOBJECT_BASIC_PROCESS_ID_LIST
[JobHelper2]::QueryInformationJobObject($hJob, 3, [ref]$pidListAfter, [Runtime.InteropServices.Marshal]::SizeOf($pidListAfter), [ref]$retLen) | Out-Null

$closeOk = [JobHelper2]::CloseHandle($hJob)
[JobHelper2]::CloseHandle($pi.hThread) | Out-Null
[JobHelper2]::CloseHandle($pi.hProcess) | Out-Null

$surviving = @()
foreach ($p in $pids) { if (Get-Process -Id $p -ErrorAction SilentlyContinue) { $surviving += $p } }

@{
  setOk = $setOk; cpOk = $cpOk; assignOk = $assignOk; termOk = $termOk; closeOk = $closeOk
  pidsInJob = $pids
  assignedAfterTerminate = $pidListAfter.NumberOfAssignedProcesses
  surviving = $surviving
} | ConvertTo-Json -Compress