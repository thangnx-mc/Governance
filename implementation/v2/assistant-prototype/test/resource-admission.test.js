'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const { METRIC_STATUS, buildMetricEnvelope } = require('../src/resource-telemetry');
const {
  HEALTH_DECISIONS,
  ADMISSION_OUTCOMES,
  PROFILES,
  createResourceAdmissionController,
  formatAdmissionReport,
} = require('../src/resource-admission');

function makeSnapshot(nowMs, overrides = {}) {
  const ts = new Date(nowMs).toISOString();
  return {
    collectedAtUtc: ts,
    physicalAvailRam: buildMetricEnvelope({ value: 3000, source: 'win32:GlobalMemoryStatusEx', timestampUtc: ts, status: METRIC_STATUS.OBSERVED }),
    commitLimit: buildMetricEnvelope({ value: 34000, source: 'win32:GetPerformanceInfo', timestampUtc: ts, status: METRIC_STATUS.OBSERVED }),
    commitTotal: buildMetricEnvelope({ value: 26000, source: 'win32:GetPerformanceInfo', timestampUtc: ts, status: METRIC_STATUS.OBSERVED }),
    commitHeadroom: buildMetricEnvelope({ value: 8000, source: 'win32:GetPerformanceInfo', timestampUtc: ts, status: METRIC_STATUS.OBSERVED }),
    pagefileStatus: buildMetricEnvelope({ value: 3500, source: 'wmi:Win32_PageFileUsage', timestampUtc: ts, status: METRIC_STATUS.OBSERVED, diagnosticOnly: true, totalAllocatedMiB: 18432 }),
    dedicatedVramFree: buildMetricEnvelope({ value: 3000, source: 'nvidia-smi', timestampUtc: ts, status: METRIC_STATUS.OBSERVED }),
    sharedGpuMemory: buildMetricEnvelope({ value: 1200, source: 'wmi:GPUAdapterMemory', timestampUtc: ts, status: METRIC_STATUS.OBSERVED, diagnosticOnly: true }),
    processMemory: buildMetricEnvelope({ value: 100, source: 'win32:Get-Process', timestampUtc: ts, status: METRIC_STATUS.OBSERVED, processes: [] }),
    ...overrides,
  };
}

describe('Unit Tests (Mocked): Resource Admission Controller', () => {
  test('GPU Q4 and Q8 healthy, warning, and hard-minimum blocking classification', () => {
    let nowMs = 1797500000000;
    let current = makeSnapshot(nowMs);
    const ctrl = createResourceAdmissionController({
      telemetryProvider: () => current,
      nowMsFn: () => nowMs,
    });

    // GPU_Q4 healthy
    let r = ctrl.evaluatePreStart({ profile: PROFILES.GPU_Q4 });
    assert.equal(r.decision, HEALTH_DECISIONS.HEALTHY);
    assert.equal(r.admitted, true);
    assert.equal(r.thresholdStatus, 'PROVISIONAL_ESTIMATE');

    // GPU_Q4 warning on commit headroom (2,000-2,499 MiB)
    current = makeSnapshot(nowMs, {
      commitHeadroom: buildMetricEnvelope({ value: 2200, source: 'win32:GetPerformanceInfo', timestampUtc: new Date(nowMs).toISOString(), status: METRIC_STATUS.OBSERVED }),
    });
    r = ctrl.evaluatePreStart({ profile: PROFILES.GPU_Q4 });
    assert.equal(r.decision, HEALTH_DECISIONS.WARNING);
    assert.equal(r.admitted, true);
    assert.ok(r.warningConditions.some((w) => w.startsWith('commitHeadroom:')));

    // GPU_Q8 hard block on VRAM (< 2,600 MiB)
    current = makeSnapshot(nowMs, {
      dedicatedVramFree: buildMetricEnvelope({ value: 2500, source: 'nvidia-smi', timestampUtc: new Date(nowMs).toISOString(), status: METRIC_STATUS.OBSERVED }),
    });
    r = ctrl.evaluatePreStart({ profile: PROFILES.GPU_Q8 });
    assert.equal(r.decision, HEALTH_DECISIONS.RESOURCE_BLOCKED);
    assert.equal(r.admitted, false);
  });

  test('CPU Q4 and Q8 thresholds and GPU unavailability CPU fallback behavior', () => {
    let nowMs = 1797500000000;
    const ts = new Date(nowMs).toISOString();
    let current = makeSnapshot(nowMs, {
      dedicatedVramFree: buildMetricEnvelope({ value: null, source: 'nvidia-smi', timestampUtc: ts, status: METRIC_STATUS.UNKNOWN, errorCode: 'EXECUTABLE_NOT_FOUND' }),
      physicalAvailRam: buildMetricEnvelope({ value: 3400, source: 'win32:GlobalMemoryStatusEx', timestampUtc: ts, status: METRIC_STATUS.OBSERVED }),
      commitHeadroom: buildMetricEnvelope({ value: 3400, source: 'win32:GetPerformanceInfo', timestampUtc: ts, status: METRIC_STATUS.OBSERVED }),
    });

    const ctrl = createResourceAdmissionController({
      telemetryProvider: () => current,
      nowMsFn: () => nowMs,
      allowCpuFallback: true,
    });

    // GPU_Q4 falls back to CPU_Q4 (3400 >= 3200 -> WARNING, admitted)
    let r = ctrl.evaluatePreStart({ profile: PROFILES.GPU_Q4 });
    assert.equal(r.profile, PROFILES.CPU_Q4);
    assert.equal(r.fallbackFromProfile, PROFILES.GPU_Q4);
    assert.equal(r.decision, HEALTH_DECISIONS.WARNING);
    assert.equal(r.admitted, true);

    // GPU_Q8 falls back to CPU_Q8, which requires >= 4000 -> RESOURCE_BLOCKED
    r = ctrl.evaluatePreStart({ profile: PROFILES.GPU_Q8 });
    assert.equal(r.decision, HEALTH_DECISIONS.RESOURCE_BLOCKED);
    assert.equal(r.admitted, false);
  });

  test('missing, stale, or UNKNOWN mandatory telemetry fails closed even if pagefile/shared GPU are large', () => {
    const nowMs = 1797500000000;
    const staleTs = new Date(nowMs - 30000).toISOString();
    const current = makeSnapshot(nowMs, {
      physicalAvailRam: buildMetricEnvelope({ value: 5000, source: 'win32:GlobalMemoryStatusEx', timestampUtc: staleTs, status: METRIC_STATUS.OBSERVED }),
    });
    const ctrl = createResourceAdmissionController({
      telemetryProvider: () => current,
      nowMsFn: () => nowMs,
    });
    const r = ctrl.evaluatePreStart({ profile: PROFILES.GPU_Q4 });
    assert.equal(r.decision, HEALTH_DECISIONS.RESOURCE_BLOCKED);
    assert.equal(r.admitted, false);
    assert.ok(r.failedConditions.includes('physicalAvailRam:STALE_TIMESTAMP'));
  });

  test('separates WARNING health classification from configured admission policy', () => {
    const nowMs = 1797500000000;
    const ts = new Date(nowMs).toISOString();
    const current = makeSnapshot(nowMs, {
      physicalAvailRam: buildMetricEnvelope({ value: 1900, source: 'win32:GlobalMemoryStatusEx', timestampUtc: ts, status: METRIC_STATUS.OBSERVED }),
    });
    const strictCtrl = createResourceAdmissionController({
      telemetryProvider: () => current,
      nowMsFn: () => nowMs,
      allowOnWarning: false,
    });
    const r = strictCtrl.evaluatePreStart({ profile: PROFILES.GPU_Q4 });
    assert.equal(r.decision, HEALTH_DECISIONS.WARNING);
    assert.equal(r.admitted, false);
    assert.equal(r.admissionOutcome, ADMISSION_OUTCOMES.DENIED);
    assert.equal(r.admissionReason, 'WARNING_DENIED_BY_POLICY');
  });

  test('hysteresis enforces 15s cooldown, +300/+250 MiB recovery buffer, and 2 polls 5s apart', () => {
    let nowMs = 1797500000000;
    let current = makeSnapshot(nowMs, {
      physicalAvailRam: buildMetricEnvelope({ value: 1700, source: 'win32:GlobalMemoryStatusEx', timestampUtc: new Date(nowMs).toISOString(), status: METRIC_STATUS.OBSERVED }),
    });
    const ctrl = createResourceAdmissionController({
      telemetryProvider: () => current,
      nowMsFn: () => nowMs,
    });

    // 1. Blocked at t=0
    let r = ctrl.evaluatePreStart({ profile: PROFILES.GPU_Q4 });
    assert.equal(r.admitted, false);

    // 2. Oscillates just above hard min (1850 < 1800+300) at t=20s -> still blocked
    nowMs += 20000;
    current = makeSnapshot(nowMs, {
      physicalAvailRam: buildMetricEnvelope({ value: 1850, source: 'win32:GlobalMemoryStatusEx', timestampUtc: new Date(nowMs).toISOString(), status: METRIC_STATUS.OBSERVED }),
    });
    r = ctrl.evaluatePreStart({ profile: PROFILES.GPU_Q4 });
    assert.equal(r.admitted, false);

    // 3. Exceeds recovery buffer (2150 >= 2100), poll 1 at t=21s -> pending 2nd poll
    nowMs += 1000;
    current = makeSnapshot(nowMs, {
      physicalAvailRam: buildMetricEnvelope({ value: 2150, source: 'win32:GlobalMemoryStatusEx', timestampUtc: new Date(nowMs).toISOString(), status: METRIC_STATUS.OBSERVED }),
    });
    r = ctrl.evaluatePreStart({ profile: PROFILES.GPU_Q4 });
    assert.equal(r.admitted, false);
    assert.equal(r.admissionReason, 'HYSTERESIS_RECOVERY_PENDING');

    // 4. Too soon (t=23s, <5s apart) -> still 1/2
    nowMs += 2000;
    current = makeSnapshot(nowMs, {
      physicalAvailRam: buildMetricEnvelope({ value: 2150, source: 'win32:GlobalMemoryStatusEx', timestampUtc: new Date(nowMs).toISOString(), status: METRIC_STATUS.OBSERVED }),
    });
    r = ctrl.evaluatePreStart({ profile: PROFILES.GPU_Q4 });
    assert.equal(r.admitted, false);

    // 5. Poll 2 at t=26s (>=5s apart) -> admitted
    nowMs += 3000;
    current = makeSnapshot(nowMs, {
      physicalAvailRam: buildMetricEnvelope({ value: 2150, source: 'win32:GlobalMemoryStatusEx', timestampUtc: new Date(nowMs).toISOString(), status: METRIC_STATUS.OBSERVED }),
    });
    r = ctrl.evaluatePreStart({ profile: PROFILES.GPU_Q4 });
    assert.equal(r.admitted, true);
    assert.equal(r.admissionOutcome, ADMISSION_OUTCOMES.ADMITTED);

    const formatted = formatAdmissionReport(r);
    assert.ok(formatted.includes('Physical RAM Available:'));
    assert.ok(formatted.includes('Commit Headroom:'));
    assert.ok(formatted.includes('Pagefile (Diagnostic Only):'));
    assert.ok(formatted.includes('Shared GPU Memory (Diagnostic Only):'));
    assert.equal(formatted.includes('total available memory'), false);
  });

  test('approximate WMI commit headroom fails closed by default', () => {
    const nowMs = 1797500000000;
    const ts = new Date(nowMs).toISOString();
    const current = makeSnapshot(nowMs, {
      commitHeadroom: buildMetricEnvelope({
        value: 8000,
        source: 'wmi:Win32_OperatingSystem.FreeVirtualMemory',
        timestampUtc: ts,
        status: METRIC_STATUS.OBSERVED,
        semantics: 'wmi_approximate_not_exact_getperformanceinfo',
      }),
    });
    const ctrl = createResourceAdmissionController({
      telemetryProvider: () => current,
      nowMsFn: () => nowMs,
    });
    const r = ctrl.evaluatePreStart({ profile: PROFILES.GPU_Q4 });
    assert.equal(r.decision, HEALTH_DECISIONS.RESOURCE_BLOCKED);
    assert.equal(r.admitted, false);
    assert.ok(r.failedConditions.includes('commitHeadroom:APPROXIMATE_WMI_COMMIT_NOT_AUTHORITATIVE'));
  });
});
