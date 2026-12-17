'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const {
  METRIC_STATUS,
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
} = require('../src/resource-telemetry');

const TS = '2026-12-18T00:00:00.000Z';

describe('Unit Tests (Mocked): Resource Telemetry', () => {
  test('physical RAM conversion from GlobalMemoryStatusEx and WMI fallback semantics', () => {
    const win32 = parsePhysicalRam({
      rawWin32: { okMs: true, ullAvailPhys: 2048 * BYTES_PER_MIB, ullTotalPhys: 16384 * BYTES_PER_MIB },
      timestampUtc: TS,
    });
    assert.equal(win32.status, METRIC_STATUS.OBSERVED);
    assert.equal(win32.value, 2048);
    assert.equal(win32.unit, 'MiB');
    assert.equal(win32.source, 'win32:GlobalMemoryStatusEx');
    assert.equal(win32.diagnosticOnly, false);

    const wmi = parsePhysicalRam({
      rawWin32: { okMs: false, errMs: 5 },
      rawWmi: { freePhysicalMemoryKiB: 2048 * 1024 },
      timestampUtc: TS,
    });
    assert.equal(wmi.status, METRIC_STATUS.OBSERVED);
    assert.equal(wmi.value, 2048);
    assert.equal(wmi.source, 'wmi:Win32_OperatingSystem.FreePhysicalMemory');
    assert.equal(wmi.semantics, 'wmi_fallback_kilobytes_rounded');
  });

  test('commit conversion, headroom calculation, underflow, and WMI fallback', () => {
    const ok = parseCommitMetrics({
      rawWin32: { okPi: true, pageSize: 4096, commitTotalPages: 262144, commitLimitPages: 1048576 },
      timestampUtc: TS,
    });
    assert.equal(ok.commitTotal.value, 1024);
    assert.equal(ok.commitLimit.value, 4096);
    assert.equal(ok.commitHeadroom.value, 3072);
    assert.equal(ok.commitHeadroom.source, 'win32:GetPerformanceInfo');

    const underflow = parseCommitMetrics({
      rawWin32: { okPi: true, pageSize: 4096, commitTotalPages: 2000, commitLimitPages: 1000 },
      timestampUtc: TS,
    });
    assert.equal(underflow.commitHeadroom.status, METRIC_STATUS.ERROR);
    assert.equal(underflow.commitHeadroom.value, null);
    assert.equal(underflow.commitHeadroom.errorCode, 'COMMIT_UNDERFLOW');

    const invalidPage = parseCommitMetrics({
      rawWin32: { okPi: true, pageSize: 0, commitTotalPages: 10, commitLimitPages: 20 },
      timestampUtc: TS,
    });
    assert.equal(invalidPage.commitHeadroom.status, METRIC_STATUS.ERROR);
    assert.equal(invalidPage.commitHeadroom.value, null);

    const wmi = parseCommitMetrics({
      rawWin32: { okPi: false, errPi: 5 },
      rawWmi: { totalVirtualMemoryKiB: 8192 * 1024, freeVirtualMemoryKiB: 3000 * 1024 },
      timestampUtc: TS,
    });
    assert.equal(wmi.commitHeadroom.status, METRIC_STATUS.OBSERVED);
    assert.equal(wmi.commitHeadroom.value, 3000);
    assert.equal(wmi.commitHeadroom.semantics, 'wmi_approximate_not_exact_getperformanceinfo');
  });

  test('UNKNOWN and ERROR envelopes always force value: null and stale timestamps fail freshness', () => {
    const unk = buildMetricEnvelope({ value: 999, status: METRIC_STATUS.UNKNOWN, timestampUtc: TS });
    assert.equal(unk.value, null);
    assert.equal(unk.status, METRIC_STATUS.UNKNOWN);

    const err = buildMetricEnvelope({ value: 123, status: METRIC_STATUS.ERROR, errorCode: 'API_FAIL', timestampUtc: TS });
    assert.equal(err.value, null);
    assert.equal(err.errorCode, 'API_FAIL');

    const neg = buildMetricEnvelope({ value: -5, status: METRIC_STATUS.OBSERVED, timestampUtc: TS });
    assert.equal(neg.status, METRIC_STATUS.ERROR);
    assert.equal(neg.value, null);

    const nowMs = Date.parse(TS);
    assert.equal(isMetricFresh({ timestampUtc: TS }, nowMs, 15000), true);
    assert.equal(isMetricFresh({ timestampUtc: TS }, nowMs + 20000, 15000), false);
    assert.equal(isMetricFresh({ timestampUtc: 'not-a-date' }, nowMs, 15000), false);
  });

  test('pagefile is diagnosticOnly in verified MiB (Win32_PageFileUsage megabytes) and dedicated vs shared GPU / DXGI semantics are separated', () => {
    const pf = parsePagefileStatus({
      rawPagefiles: [{ Name: 'C:\\pagefile.sys', AllocatedBaseSize: 18432, CurrentUsage: 3500, PeakUsage: 5000 }],
      timestampUtc: TS,
    });
    assert.equal(pf.diagnosticOnly, true);
    assert.equal(pf.unit, 'MiB');
    assert.equal(pf.semantics, 'wmi_win32_pagefileusage_megabytes_verified');
    assert.equal(pf.totalAllocatedMiB, 18432);
    assert.equal(pf.totalCurrentUsageMiB, 3500);
    assert.equal(pf.files[0].peakUsageMiB, 5000);

    const nv = parseDedicatedVram({
      nvidiaSmiStdout: 'NVIDIA GeForce RTX 3050 Ti Laptop GPU, 4096, 1004, 2959\n',
      timestampUtc: TS,
    });
    assert.equal(nv.status, METRIC_STATUS.OBSERVED);
    assert.equal(nv.value, 2959);
    assert.equal(nv.physicalTotalMiB, 4096);

    const dxgi = parseDedicatedVram({
      nvidiaSmiError: { code: 'ENOENT' },
      dxgiLocal: { budgetMiB: 3400, currentUsageMiB: 900 },
      timestampUtc: TS,
    });
    assert.equal(dxgi.status, METRIC_STATUS.UNKNOWN);
    assert.equal(dxgi.value, null);
    assert.equal(dxgi.errorCode, 'DXGI_BUDGET_NOT_PHYSICAL_FREE_VRAM');
    assert.equal(dxgi.dxgiBudgetMiB, 3400);

    const shared = parseSharedGpuMemory({ rawSharedMiB: 1200, timestampUtc: TS });
    assert.equal(shared.diagnosticOnly, true);
    assert.equal(shared.value, 1200);
  });

  test('per-process memory strictly separates Working Set and Private Bytes', () => {
    const pm = parseProcessMemory({
      rawProcesses: [
        {
          pid: 4321,
          processName: 'node',
          executablePath: 'C:\\Program Files\\nodejs\\node.exe',
          startTimeUtc: TS,
          workingSetBytes: 120 * BYTES_PER_MIB,
          privateBytes: 85 * BYTES_PER_MIB,
        },
      ],
      gpuAppsByPid: { 4321: 0 },
      timestampUtc: TS,
    });
    assert.equal(pm.status, METRIC_STATUS.OBSERVED);
    assert.equal(pm.processes[0].workingSetMiB, 120);
    assert.equal(pm.processes[0].privateBytesMiB, 85);
    assert.notEqual(pm.processes[0].workingSetMiB, pm.processes[0].privateBytesMiB);
  });
});

describe('Windows Host Integration: Live Telemetry', { skip: process.platform !== 'win32' }, () => {
  test('collectWindowsTelemetry prefers primary Win32 APIs and observes realistic pagefile MiB', () => {
    const snap = collectWindowsTelemetry({ trackedPids: [process.pid] });
    assert.equal(snap.physicalAvailRam.status, METRIC_STATUS.OBSERVED);
    assert.equal(snap.physicalAvailRam.source, 'win32:GlobalMemoryStatusEx');
    assert.ok(snap.physicalAvailRam.value > 0);

    assert.equal(snap.commitLimit.status, METRIC_STATUS.OBSERVED);
    assert.equal(snap.commitTotal.status, METRIC_STATUS.OBSERVED);
    assert.equal(snap.commitHeadroom.status, METRIC_STATUS.OBSERVED);
    assert.equal(snap.commitHeadroom.source, 'win32:GetPerformanceInfo');

    assert.equal(snap.pagefileStatus.diagnosticOnly, true);
    assert.equal(snap.pagefileStatus.unit, 'MiB');
    if (snap.pagefileStatus.status === METRIC_STATUS.OBSERVED && snap.physicalAvailRam.totalPhysicalMiB) {
      // Cross-check: CommitLimit ≈ PhysicalTotal + PagefileAllocatedBaseSize (MiB)
      const expectedPagefileMiB = snap.commitLimit.value - snap.physicalAvailRam.totalPhysicalMiB;
      assert.ok(Math.abs(snap.pagefileStatus.totalAllocatedMiB - expectedPagefileMiB) < 512);
    }
    assert.equal(snap.sharedGpuMemory.diagnosticOnly, true);

    assert.equal(snap.processMemory.status, METRIC_STATUS.OBSERVED);
    assert.equal(snap.processMemory.processes.length, 1);
    assert.equal(snap.processMemory.processes[0].pid, process.pid);
    assert.ok(snap.processMemory.processes[0].workingSetMiB > 0);
    assert.ok(snap.processMemory.processes[0].privateBytesMiB > 0);
  });

  test('collectWindowsTelemetry actually invokes WMI fallback when primary Win32 memory APIs fail', () => {
    const snap = collectWindowsTelemetry({
      trackedPids: [process.pid],
      forcePrimaryMemoryFailure: true,
    });
    assert.equal(snap.physicalAvailRam.status, METRIC_STATUS.OBSERVED);
    assert.equal(snap.physicalAvailRam.source, 'wmi:Win32_OperatingSystem.FreePhysicalMemory');
    assert.ok(snap.physicalAvailRam.value > 0);

    assert.equal(snap.commitHeadroom.status, METRIC_STATUS.OBSERVED);
    assert.equal(snap.commitHeadroom.source, 'wmi:Win32_OperatingSystem.FreeVirtualMemory');
    assert.equal(snap.commitHeadroom.semantics, 'wmi_approximate_not_exact_getperformanceinfo');
    assert.ok(snap.commitHeadroom.value > 0);
  });
});
