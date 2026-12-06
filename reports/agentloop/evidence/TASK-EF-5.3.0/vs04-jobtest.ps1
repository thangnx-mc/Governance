$code = @"
using System;
using System.Runtime.InteropServices;

public class JobHelper {
  [StructLayout(LayoutKind.Sequential)]
  public struct STARTUPINFO {
    public int cb;
    public string lpReserved;
    public string lpDesktop;
    public string lpTitle;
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
  public static extern bool CloseHandle(IntPtr hObject);
}
"@
Add-Type -TypeDefinition $code -Language CSharp

$jobName = "Local\GovSpikeJob-" + ([guid]::NewGuid().ToString('N').Substring(0,8))
$hJob = [JobHelper]::CreateJobObjectW([IntPtr]::Zero, $jobName)
if ($hJob -eq [IntPtr]::Zero) { throw "CreateJobObjectW failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }

$ext = New-Object JobHelper+JOBOBJECT_EXTENDED_LIMIT_INFORMATION
$ext.BasicLimitInformation.LimitFlags = 0x2000
$sz = [Runtime.InteropServices.Marshal]::SizeOf($ext)
if (-not [JobHelper]::SetInformationJobObject($hJob, 9, [ref]$ext, $sz)) {
  throw "SetInformationJobObject failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
}

$si = New-Object JobHelper+STARTUPINFO
$si.cb = [Runtime.InteropServices.Marshal]::SizeOf($si)
$pi = New-Object JobHelper+PROCESS_INFORMATION
$nodeExe = (Get-Command node).Source
$cmdLine = "`"$nodeExe`" -e `"const {spawn}=require('child_process'); spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'}); setTimeout(()=>{},60000);`""
$ok = [JobHelper]::CreateProcessW($nodeExe, $cmdLine, [IntPtr]::Zero, [IntPtr]::Zero, $false, 0x00000004, [IntPtr]::Zero, $env:TEMP, [ref]$si, [ref]$pi)
if (-not $ok) { throw "CreateProcessW failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }

$assigned = [JobHelper]::AssignProcessToJobObject($hJob, $pi.hProcess)
$resumed = [JobHelper]::ResumeThread($pi.hThread)
Start-Sleep -Milliseconds 700

$pidList = New-Object JobHelper+JOBOBJECT_BASIC_PROCESS_ID_LIST
$pidListSize = [Runtime.InteropServices.Marshal]::SizeOf($pidList)
$retLen = 0
$queried = [JobHelper]::QueryInformationJobObject($hJob, 3, [ref]$pidList, $pidListSize, [ref]$retLen)
$pidsInJob = @()
for ($i = 0; $i -lt $pidList.NumberOfProcessIdsInList; $i++) {
  $pidsInJob += [int]$pidList.ProcessIdList[$i].ToUInt32()
}

[JobHelper]::CloseHandle($pi.hThread) | Out-Null
[JobHelper]::CloseHandle($pi.hProcess) | Out-Null
[JobHelper]::CloseHandle($hJob) | Out-Null
Start-Sleep -Milliseconds 1500

$surviving = @()
foreach ($p in $pidsInJob) {
  if (Get-Process -Id $p -ErrorAction SilentlyContinue) { $surviving += $p }
}

@{
  jobName = $jobName
  parentPid = $pi.dwProcessId
  assigned = $assigned
  resumePrevCount = $resumed
  queried = $queried
  assignedCountBeforeClose = $pidList.NumberOfAssignedProcesses
  pidsInJob = $pidsInJob
  survivingAfterClose = $surviving
} | ConvertTo-Json -Compress