'use strict';

const { execFileSync } = require('node:child_process');

const METRIC_STATUS = Object.freeze({
  OBSERVED: 'OBSERVED',
  UNKNOWN: 'UNKNOWN',
  ERROR: 'ERROR',
});

const DEFAULT_MAX_AGE_MS = 15000;
const BYTES_PER_MIB = 1048576;

const WIN32_TELEMETRY_CS = `
using System;
using System.Runtime.InteropServices;

public static class GovPhaseATelemetry {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
  public struct MEMORYSTATUSEX {
    public uint dwLength;
    public uint dwMemoryLoad;
    public ulong ullTotalPhys;
    public ulong ullAvailPhys;
    public ulong ullTotalPageFile;
    public ulong ullAvailPageFile;
    public ulong ullTotalVirtual;
    public ulong ullAvailVirtual;
    public ulong ullAvailExtendedVirtual;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct PERFORMANCE_INFORMATION {
    public uint cb;
    public UIntPtr CommitTotal;
    public UIntPtr CommitLimit;
    public UIntPtr CommitPeak;
    public UIntPtr PhysicalTotal;
    public UIntPtr PhysicalAvailable;
    public UIntPtr SystemCache;
    public UIntPtr KernelTotal;
    public UIntPtr KernelPaged;
    public UIntPtr KernelNonpaged;
    public UIntPtr PageSize;
    public uint HandleCount;
    public uint ProcessCount;
    public uint ThreadCount;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
  public static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);

  [DllImport("psapi.dll", SetLastError = true)]
  public static extern bool GetPerformanceInfo(out PERFORMANCE_INFORMATION pPerformanceInformation, uint cb);

  public static object SampleMemory() {
    var ms = new MEMORYSTATUSEX();
    ms.dwLength = (uint)Marshal.SizeOf(typeof(MEMORYSTATUSEX));
    bool okMs = GlobalMemoryStatusEx(ref ms);
    int errMs = okMs ? 0 : Marshal.GetLastWin32Error();

    var pi = new PERFORMANCE_INFORMATION();
    uint cb = (uint)Marshal.SizeOf(typeof(PERFORMANCE_INFORMATION));
    bool okPi = GetPerformanceInfo(out pi, cb);
    int errPi = okPi ? 0 : Marshal.GetLastWin32Error();

    return new {
      okMs,
      errMs,
      ullTotalPhys = okMs ? (double)ms.ullTotalPhys : -1.0,
      ullAvailPhys = okMs ? (double)ms.ullAvailPhys : -1.0,
      okPi,
      errPi,
      pageSize = okPi ? (double)pi.PageSize.ToUInt64() : -1.0,
      commitTotalPages = okPi ? (double)pi.CommitTotal.ToUInt64() : -1.0,
      commitLimitPages = okPi ? (double)pi.CommitLimit.ToUInt64() : -1.0
    };
  }
}
`;

function toUtcIso(nowMs) {
  return new Date(nowMs).toISOString();
}

function isFiniteNonNegative(val) {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0;
}

function roundMiB(val) {
  return Math.round(val * 10) / 10;
}

function buildMetricEnvelope({
  value = null,
  unit = 'MiB',
  source = 'unknown',
  timestampUtc = new Date().toISOString(),
  status = METRIC_STATUS.UNKNOWN,
  errorCode = null,
  diagnosticOnly = false,
  ...extra
} = {}) {
  if (!Object.values(METRIC_STATUS).includes(status)) {
    return {
      value: null,
      unit,
      source,
      timestampUtc,
      status: METRIC_STATUS.ERROR,
      errorCode: 'INVALID_METRIC_STATUS',
      diagnosticOnly: Boolean(diagnosticOnly),
    };
  }
  if (status !== METRIC_STATUS.OBSERVED) {
    return {
      value: null,
      unit,
      source,
      timestampUtc,
      status,
      errorCode: errorCode || (status === METRIC_STATUS.UNKNOWN ? 'METRIC_UNAVAILABLE' : 'METRIC_ERROR'),
      diagnosticOnly: Boolean(diagnosticOnly),
      ...extra,
    };
  }
  if (value !== null && (typeof value === 'number' && (!Number.isFinite(value) || value < 0))) {
    return {
      value: null,
      unit,
      source,
      timestampUtc,
      status: METRIC_STATUS.ERROR,
      errorCode: 'INVALID_METRIC_VALUE',
      diagnosticOnly: Boolean(diagnosticOnly),
    };
  }
  return {
    value,
    unit,
    source,
    timestampUtc,
    status: METRIC_STATUS.OBSERVED,
    errorCode: null,
    diagnosticOnly: Boolean(diagnosticOnly),
    ...extra,
  };
}

function isMetricFresh(metric, nowMs = Date.now(), maxAgeMs = DEFAULT_MAX_AGE_MS) {
  if (!metric || typeof metric !== 'object' || typeof metric.timestampUtc !== 'string') {
    return false;
  }
  const tsMs = Date.parse(metric.timestampUtc);
  if (!Number.isFinite(tsMs)) {
    return false;
  }
  const delta = nowMs - tsMs;
  return delta >= -5000 && delta <= maxAgeMs;
}

function parsePhysicalRam({ rawWin32, rawWmi, timestampUtc }) {
  if (rawWin32 && rawWin32.okMs && isFiniteNonNegative(rawWin32.ullAvailPhys)) {
    const availMiB = roundMiB(rawWin32.ullAvailPhys / BYTES_PER_MIB);
    const totalMiB = isFiniteNonNegative(rawWin32.ullTotalPhys) ? roundMiB(rawWin32.ullTotalPhys / BYTES_PER_MIB) : null;
    return buildMetricEnvelope({
      value: availMiB,
      unit: 'MiB',
      source: 'win32:GlobalMemoryStatusEx',
      timestampUtc,
      status: METRIC_STATUS.OBSERVED,
      diagnosticOnly: false,
      totalPhysicalMiB: totalMiB,
    });
  }
  if (rawWmi && isFiniteNonNegative(rawWmi.freePhysicalMemoryKiB)) {
    return buildMetricEnvelope({
      value: roundMiB(rawWmi.freePhysicalMemoryKiB / 1024),
      unit: 'MiB',
      source: 'wmi:Win32_OperatingSystem.FreePhysicalMemory',
      timestampUtc,
      status: METRIC_STATUS.OBSERVED,
      diagnosticOnly: false,
      semantics: 'wmi_fallback_kilobytes_rounded',
    });
  }
  return buildMetricEnvelope({
    value: null,
    unit: 'MiB',
    source: rawWin32 ? 'win32:GlobalMemoryStatusEx' : 'unavailable',
    timestampUtc,
    status: rawWin32 && rawWin32.okMs === false ? METRIC_STATUS.ERROR : METRIC_STATUS.UNKNOWN,
    errorCode: rawWin32 && rawWin32.errMs ? `WIN32_ERR_${rawWin32.errMs}` : 'PHYSICAL_RAM_UNAVAILABLE',
    diagnosticOnly: false,
  });
}

function parseCommitMetrics({ rawWin32, rawWmi, timestampUtc }) {
  if (rawWin32 && rawWin32.okPi) {
    const { pageSize, commitTotalPages, commitLimitPages } = rawWin32;
    if (
      !isFiniteNonNegative(pageSize) || pageSize <= 0 ||
      !isFiniteNonNegative(commitTotalPages) ||
      !isFiniteNonNegative(commitLimitPages)
    ) {
      const errEnv = (code) => buildMetricEnvelope({
        value: null,
        unit: 'MiB',
        source: 'win32:GetPerformanceInfo',
        timestampUtc,
        status: METRIC_STATUS.ERROR,
        errorCode: code,
        diagnosticOnly: false,
      });
      return {
        commitLimit: errEnv('INVALID_COMMIT_INPUT'),
        commitTotal: errEnv('INVALID_COMMIT_INPUT'),
        commitHeadroom: errEnv('INVALID_COMMIT_INPUT'),
      };
    }
    const commitTotalBytes = commitTotalPages * pageSize;
    const commitLimitBytes = commitLimitPages * pageSize;
    if (!Number.isFinite(commitTotalBytes) || !Number.isFinite(commitLimitBytes)) {
      const errEnv = buildMetricEnvelope({
        value: null,
        unit: 'MiB',
        source: 'win32:GetPerformanceInfo',
        timestampUtc,
        status: METRIC_STATUS.ERROR,
        errorCode: 'COMMIT_OVERFLOW',
        diagnosticOnly: false,
      });
      return { commitLimit: errEnv, commitTotal: errEnv, commitHeadroom: errEnv };
    }
    if (commitLimitBytes < commitTotalBytes) {
      const errEnv = buildMetricEnvelope({
        value: null,
        unit: 'MiB',
        source: 'win32:GetPerformanceInfo',
        timestampUtc,
        status: METRIC_STATUS.ERROR,
        errorCode: 'COMMIT_UNDERFLOW',
        diagnosticOnly: false,
      });
      return { commitLimit: errEnv, commitTotal: errEnv, commitHeadroom: errEnv };
    }
    const limitMiB = roundMiB(commitLimitBytes / BYTES_PER_MIB);
    const totalMiB = roundMiB(commitTotalBytes / BYTES_PER_MIB);
    const headroomMiB = roundMiB((commitLimitBytes - commitTotalBytes) / BYTES_PER_MIB);
    return {
      commitLimit: buildMetricEnvelope({
        value: limitMiB,
        unit: 'MiB',
        source: 'win32:GetPerformanceInfo',
        timestampUtc,
        status: METRIC_STATUS.OBSERVED,
        diagnosticOnly: false,
      }),
      commitTotal: buildMetricEnvelope({
        value: totalMiB,
        unit: 'MiB',
        source: 'win32:GetPerformanceInfo',
        timestampUtc,
        status: METRIC_STATUS.OBSERVED,
        diagnosticOnly: false,
      }),
      commitHeadroom: buildMetricEnvelope({
        value: headroomMiB,
        unit: 'MiB',
        source: 'win32:GetPerformanceInfo',
        timestampUtc,
        status: METRIC_STATUS.OBSERVED,
        diagnosticOnly: false,
      }),
    };
  }

  if (
    rawWmi &&
    isFiniteNonNegative(rawWmi.totalVirtualMemoryKiB) &&
    isFiniteNonNegative(rawWmi.freeVirtualMemoryKiB) &&
    rawWmi.totalVirtualMemoryKiB >= rawWmi.freeVirtualMemoryKiB
  ) {
    const limitMiB = roundMiB(rawWmi.totalVirtualMemoryKiB / 1024);
    const headroomMiB = roundMiB(rawWmi.freeVirtualMemoryKiB / 1024);
    const totalMiB = roundMiB((rawWmi.totalVirtualMemoryKiB - rawWmi.freeVirtualMemoryKiB) / 1024);
    const semantics = 'wmi_approximate_not_exact_getperformanceinfo';
    return {
      commitLimit: buildMetricEnvelope({
        value: limitMiB,
        unit: 'MiB',
        source: 'wmi:Win32_OperatingSystem.TotalVirtualMemorySize',
        timestampUtc,
        status: METRIC_STATUS.OBSERVED,
        diagnosticOnly: false,
        semantics,
      }),
      commitTotal: buildMetricEnvelope({
        value: totalMiB,
        unit: 'MiB',
        source: 'wmi:Win32_OperatingSystem.VirtualMemory',
        timestampUtc,
        status: METRIC_STATUS.OBSERVED,
        diagnosticOnly: false,
        semantics,
      }),
      commitHeadroom: buildMetricEnvelope({
        value: headroomMiB,
        unit: 'MiB',
        source: 'wmi:Win32_OperatingSystem.FreeVirtualMemory',
        timestampUtc,
        status: METRIC_STATUS.OBSERVED,
        diagnosticOnly: false,
        semantics,
      }),
    };
  }

  const errCode = rawWin32 && rawWin32.errPi ? `WIN32_ERR_${rawWin32.errPi}` : 'COMMIT_METRICS_UNAVAILABLE';
  const status = rawWin32 && rawWin32.okPi === false ? METRIC_STATUS.ERROR : METRIC_STATUS.UNKNOWN;
  const unavail = buildMetricEnvelope({
    value: null,
    unit: 'MiB',
    source: rawWin32 ? 'win32:GetPerformanceInfo' : 'unavailable',
    timestampUtc,
    status,
    errorCode: errCode,
    diagnosticOnly: false,
  });
  return { commitLimit: unavail, commitTotal: unavail, commitHeadroom: unavail };
}

function parsePagefileStatus({ rawPagefiles, timestampUtc }) {
  if (!Array.isArray(rawPagefiles) || rawPagefiles.length === 0) {
    return buildMetricEnvelope({
      value: null,
      unit: 'MiB',
      source: 'wmi:Win32_PageFileUsage',
      timestampUtc,
      status: METRIC_STATUS.UNKNOWN,
      errorCode: 'PAGEFILE_INFO_UNAVAILABLE',
      diagnosticOnly: true,
      files: [],
    });
  }
  const files = [];
  let totalAllocatedMiB = 0;
  let totalCurrentUsageMiB = 0;
  for (const pf of rawPagefiles) {
    if (!pf || !isFiniteNonNegative(pf.AllocatedBaseSize) || !isFiniteNonNegative(pf.CurrentUsage)) {
      continue;
    }
    const alloc = roundMiB(pf.AllocatedBaseSize);
    const curr = roundMiB(pf.CurrentUsage);
    const peak = isFiniteNonNegative(pf.PeakUsage) ? roundMiB(pf.PeakUsage) : null;
    totalAllocatedMiB += alloc;
    totalCurrentUsageMiB += curr;
    files.push({
      name: String(pf.Name || 'unknown'),
      allocatedBaseSizeMiB: alloc,
      currentUsageMiB: curr,
      peakUsageMiB: peak,
    });
  }
  if (files.length === 0) {
    return buildMetricEnvelope({
      value: null,
      unit: 'MiB',
      source: 'wmi:Win32_PageFileUsage',
      timestampUtc,
      status: METRIC_STATUS.ERROR,
      errorCode: 'PAGEFILE_PARSE_ERROR',
      diagnosticOnly: true,
      files: [],
    });
  }
  // Microsoft Learn Win32_PageFileUsage: AllocatedBaseSize, CurrentUsage, PeakUsage have CIM qualifier units("megabytes") (MiB).
  // Verified on host: CommitLimit (34540.5 MiB) - PhysicalTotal (16108.5 MiB) = 18432.0 MiB == AllocatedBaseSize (18432).
  return buildMetricEnvelope({
    value: roundMiB(totalCurrentUsageMiB),
    unit: 'MiB',
    source: 'wmi:Win32_PageFileUsage',
    timestampUtc,
    status: METRIC_STATUS.OBSERVED,
    diagnosticOnly: true,
    semantics: 'wmi_win32_pagefileusage_megabytes_verified',
    totalAllocatedMiB: roundMiB(totalAllocatedMiB),
    totalCurrentUsageMiB: roundMiB(totalCurrentUsageMiB),
    files,
  });
}

function parseDedicatedVram({ nvidiaSmiStdout, nvidiaSmiError, dxgiLocal, timestampUtc }) {
  if (typeof nvidiaSmiStdout === 'string' && nvidiaSmiStdout.trim().length > 0) {
    const firstLine = nvidiaSmiStdout.trim().split(/\r?\n/)[0];
    const parts = firstLine.split(',').map((s) => s.trim());
    if (parts.length >= 4) {
      const gpuName = parts[0];
      const totalMiB = Number(parts[1]);
      const usedMiB = Number(parts[2]);
      const freeMiB = Number(parts[3]);
      if (isFiniteNonNegative(totalMiB) && isFiniteNonNegative(usedMiB) && isFiniteNonNegative(freeMiB)) {
        return buildMetricEnvelope({
          value: roundMiB(freeMiB),
          unit: 'MiB',
          source: 'nvidia-smi',
          timestampUtc,
          status: METRIC_STATUS.OBSERVED,
          diagnosticOnly: false,
          gpuName,
          physicalTotalMiB: roundMiB(totalMiB),
          usedMiB: roundMiB(usedMiB),
          freeMiB: roundMiB(freeMiB),
        });
      }
    }
    return buildMetricEnvelope({
      value: null,
      unit: 'MiB',
      source: 'nvidia-smi',
      timestampUtc,
      status: METRIC_STATUS.ERROR,
      errorCode: 'NVIDIA_SMI_PARSE_ERROR',
      diagnosticOnly: false,
    });
  }

  // DXGI fallback: DXGI budget is OS-managed process budget, NOT physical total VRAM.
  // Never fabricate physical free VRAM by subtracting incompatible DXGI values.
  if (dxgiLocal && isFiniteNonNegative(dxgiLocal.budgetMiB) && isFiniteNonNegative(dxgiLocal.currentUsageMiB)) {
    return buildMetricEnvelope({
      value: null,
      unit: 'MiB',
      source: 'dxgi:IDXGIAdapter3.QueryVideoMemoryInfo(LOCAL)',
      timestampUtc,
      status: METRIC_STATUS.UNKNOWN,
      errorCode: 'DXGI_BUDGET_NOT_PHYSICAL_FREE_VRAM',
      diagnosticOnly: false,
      dxgiBudgetMiB: roundMiB(dxgiLocal.budgetMiB),
      dxgiCurrentUsageMiB: roundMiB(dxgiLocal.currentUsageMiB),
    });
  }

  if (nvidiaSmiError && nvidiaSmiError.code === 'ENOENT') {
    return buildMetricEnvelope({
      value: null,
      unit: 'MiB',
      source: 'nvidia-smi',
      timestampUtc,
      status: METRIC_STATUS.UNKNOWN,
      errorCode: 'EXECUTABLE_NOT_FOUND',
      diagnosticOnly: false,
    });
  }

  return buildMetricEnvelope({
    value: null,
    unit: 'MiB',
    source: 'nvidia-smi',
    timestampUtc,
    status: nvidiaSmiError ? METRIC_STATUS.ERROR : METRIC_STATUS.UNKNOWN,
    errorCode: nvidiaSmiError ? 'NVIDIA_SMI_API_FAILURE' : 'DEDICATED_VRAM_UNAVAILABLE',
    diagnosticOnly: false,
  });
}

function parseSharedGpuMemory({ rawSharedMiB, timestampUtc }) {
  if (isFiniteNonNegative(rawSharedMiB)) {
    return buildMetricEnvelope({
      value: roundMiB(rawSharedMiB),
      unit: 'MiB',
      source: 'wmi:Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory',
      timestampUtc,
      status: METRIC_STATUS.OBSERVED,
      diagnosticOnly: true,
    });
  }
  return buildMetricEnvelope({
    value: null,
    unit: 'MiB',
    source: 'wmi:Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory',
    timestampUtc,
    status: METRIC_STATUS.UNKNOWN,
    errorCode: 'SHARED_GPU_MEMORY_UNAVAILABLE',
    diagnosticOnly: true,
  });
}

function parseProcessMemory({ rawProcesses, gpuAppsByPid = {}, timestampUtc }) {
  if (!Array.isArray(rawProcesses)) {
    return buildMetricEnvelope({
      value: null,
      unit: 'MiB',
      source: 'win32:Get-Process',
      timestampUtc,
      status: METRIC_STATUS.UNKNOWN,
      errorCode: 'PROCESS_TELEMETRY_UNAVAILABLE',
      diagnosticOnly: false,
      processes: [],
    });
  }
  const processes = rawProcesses
    .filter((p) => p && Number.isInteger(p.pid) && p.pid > 0)
    .map((p) => ({
      pid: p.pid,
      processName: p.processName || null,
      executablePath: p.executablePath || null,
      startTimeUtc: p.startTimeUtc || null,
      workingSetMiB: isFiniteNonNegative(p.workingSetBytes) ? roundMiB(p.workingSetBytes / BYTES_PER_MIB) : null,
      privateBytesMiB: isFiniteNonNegative(p.privateBytes) ? roundMiB(p.privateBytes / BYTES_PER_MIB) : null,
      gpuVramMiB: isFiniteNonNegative(gpuAppsByPid[p.pid]) ? roundMiB(gpuAppsByPid[p.pid]) : null,
    }));

  const totalPrivateMiB = roundMiB(
    processes.reduce((acc, p) => acc + (p.privateBytesMiB || 0), 0)
  );
  return buildMetricEnvelope({
    value: totalPrivateMiB,
    unit: 'MiB',
    source: 'win32:Get-Process',
    timestampUtc,
    status: METRIC_STATUS.OBSERVED,
    diagnosticOnly: false,
    processes,
  });
}

function collectWindowsTelemetry({
  trackedPids = [process.pid],
  execFileSyncFn = execFileSync,
  nowMsFn = () => Date.now(),
  platform = process.platform,
  forcePrimaryMemoryFailure = false,
} = {}) {
  const nowMs = nowMsFn();
  const timestampUtc = toUtcIso(nowMs);

  if (platform !== 'win32') {
    const unavail = (diagnosticOnly, source = 'win32') => buildMetricEnvelope({
      value: null,
      unit: 'MiB',
      source,
      timestampUtc,
      status: METRIC_STATUS.UNKNOWN,
      errorCode: 'UNSUPPORTED_PLATFORM',
      diagnosticOnly,
    });
    return {
      collectedAtUtc: timestampUtc,
      physicalAvailRam: unavail(false, 'win32:GlobalMemoryStatusEx'),
      commitLimit: unavail(false, 'win32:GetPerformanceInfo'),
      commitTotal: unavail(false, 'win32:GetPerformanceInfo'),
      commitHeadroom: unavail(false, 'win32:GetPerformanceInfo'),
      pagefileStatus: { ...unavail(true, 'wmi:Win32_PageFileUsage'), files: [] },
      dedicatedVramFree: unavail(false, 'nvidia-smi'),
      sharedGpuMemory: unavail(true, 'wmi:GPUAdapterMemory'),
      processMemory: { ...unavail(false, 'win32:Get-Process'), processes: [] },
    };
  }

  const pidList = (Array.isArray(trackedPids) ? trackedPids : [process.pid])
    .filter((id) => Number.isInteger(id) && id > 0);
  const pidCsv = pidList.join(',');

  const forceFailFlag = forcePrimaryMemoryFailure ? '$true' : '$false';
  const psScript = [
    `$ErrorActionPreference = 'SilentlyContinue'`,
    `Add-Type -TypeDefinition @"\n${WIN32_TELEMETRY_CS}\n"@`,
    `$forceFail = ${forceFailFlag}`,
    `$mem = if ($forceFail) { @{ okMs = $false; errMs = 999; ullTotalPhys = -1; ullAvailPhys = -1; okPi = $false; errPi = 999; pageSize = -1; commitTotalPages = -1; commitLimitPages = -1 } } else { [GovPhaseATelemetry]::SampleMemory() }`,
    `$wmiOs = $null`,
    `if (-not $mem.okMs -or -not $mem.okPi) { $os = Get-CimInstance Win32_OperatingSystem; if ($os) { $wmiOs = @{ freePhysicalMemoryKiB = [double]$os.FreePhysicalMemory; totalVirtualMemoryKiB = [double]$os.TotalVirtualMemorySize; freeVirtualMemoryKiB = [double]$os.FreeVirtualMemory } } }`,
    `$pf = @(Get-CimInstance Win32_PageFileUsage | ForEach-Object { @{ Name = $_.Name; AllocatedBaseSize = [double]$_.AllocatedBaseSize; CurrentUsage = [double]$_.CurrentUsage; PeakUsage = [double]$_.PeakUsage } })`,
    `$gpuShared = Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory | Measure-Object -Property SharedUsage -Sum`,
    `$sharedMiB = if ($gpuShared -and $null -ne $gpuShared.Sum) { [double]$gpuShared.Sum / 1048576.0 } else { $null }`,
    `$pids = @(${pidCsv})`,
    `$procs = @()`,
    `foreach ($id in $pids) { $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($p) { $st = $null; try { $st = $p.StartTime.ToUniversalTime().ToString('o') } catch {}; $exe = $null; try { $exe = $p.Path } catch {}; $procs += @{ pid = [int]$p.Id; processName = $p.ProcessName; executablePath = $exe; startTimeUtc = $st; workingSetBytes = [double]$p.WorkingSet64; privateBytes = [double]$p.PrivateMemorySize64 } } }`,
    `@{ mem = $mem; wmiOs = $wmiOs; pagefiles = $pf; sharedGpuMiB = $sharedMiB; processes = $procs } | ConvertTo-Json -Depth 5 -Compress`,
  ].join('; ');

  let psParsed = null;
  let psError = null;
  try {
    const out = execFileSyncFn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { encoding: 'utf8', timeout: 8000, windowsHide: true }
    );
    psParsed = JSON.parse(String(out || '').trim());
  } catch (err) {
    psError = err;
  }

  let nvidiaSmiStdout = null;
  let nvidiaSmiError = null;
  try {
    nvidiaSmiStdout = execFileSyncFn(
      'nvidia-smi',
      ['--query-gpu=name,memory.total,memory.used,memory.free', '--format=csv,noheader,nounits'],
      { encoding: 'utf8', timeout: 4000, windowsHide: true }
    );
  } catch (err) {
    nvidiaSmiError = err;
  }

  const gpuAppsByPid = {};
  if (!nvidiaSmiError) {
    try {
      const appsOut = execFileSyncFn(
        'nvidia-smi',
        ['--query-compute-apps=pid,used_gpu_memory', '--format=csv,noheader,nounits'],
        { encoding: 'utf8', timeout: 3000, windowsHide: true }
      );
      for (const line of String(appsOut || '').trim().split(/\r?\n/)) {
        const [pidStr, vramStr] = line.split(',').map((s) => s.trim());
        const pidNum = Number(pidStr);
        const vramNum = Number(vramStr);
        if (Number.isInteger(pidNum) && isFiniteNonNegative(vramNum)) {
          gpuAppsByPid[pidNum] = vramNum;
        }
      }
    } catch {
      // Optional compute-app mapping; ignore if unsupported on driver
    }
  }

  const rawMem = psParsed && psParsed.mem ? psParsed.mem : (psError ? { okMs: false, okPi: false } : null);
  const rawWmi = psParsed && psParsed.wmiOs ? psParsed.wmiOs : null;
  const physicalAvailRam = parsePhysicalRam({ rawWin32: rawMem, rawWmi, timestampUtc });
  const { commitLimit, commitTotal, commitHeadroom } = parseCommitMetrics({ rawWin32: rawMem, rawWmi, timestampUtc });
  const pagefileStatus = parsePagefileStatus({
    rawPagefiles: psParsed ? psParsed.pagefiles : null,
    timestampUtc,
  });
  const dedicatedVramFree = parseDedicatedVram({
    nvidiaSmiStdout,
    nvidiaSmiError,
    timestampUtc,
  });
  const sharedGpuMemory = parseSharedGpuMemory({
    rawSharedMiB: psParsed ? psParsed.sharedGpuMiB : null,
    timestampUtc,
  });
  const processMemory = parseProcessMemory({
    rawProcesses: psParsed ? psParsed.processes : null,
    gpuAppsByPid,
    timestampUtc,
  });

  return {
    collectedAtUtc: timestampUtc,
    physicalAvailRam,
    commitLimit,
    commitTotal,
    commitHeadroom,
    pagefileStatus,
    dedicatedVramFree,
    sharedGpuMemory,
    processMemory,
  };
}

module.exports = {
  METRIC_STATUS,
  DEFAULT_MAX_AGE_MS,
  BYTES_PER_MIB,
  buildMetricEnvelope,
  isMetricFresh,
  parsePhysicalRam,
  parseCommitMetrics,
  parsePagefileStatus,
  parseDedicatedVram,
  parseSharedGpuMemory,
  parseProcessMemory,
  collectWindowsTelemetry,
};
