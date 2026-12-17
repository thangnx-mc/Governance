'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');

const { METRIC_STATUS, buildMetricEnvelope } = require('../src/resource-telemetry');
const { PROFILES, createResourceAdmissionController } = require('../src/resource-admission');
const {
  SUPERVISOR_STATES,
  CLEANUP_OUTCOMES,
  defaultInspectProcessWindows,
  createRuntimeSupervisor,
} = require('../src/runtime-supervisor');

function makeHealthySnapshot(nowMs) {
  const ts = new Date(nowMs).toISOString();
  return {
    collectedAtUtc: ts,
    physicalAvailRam: buildMetricEnvelope({ value: 3000, source: 'win32:GlobalMemoryStatusEx', timestampUtc: ts, status: METRIC_STATUS.OBSERVED }),
    commitLimit: buildMetricEnvelope({ value: 34000, source: 'win32:GetPerformanceInfo', timestampUtc: ts, status: METRIC_STATUS.OBSERVED }),
    commitTotal: buildMetricEnvelope({ value: 26000, source: 'win32:GetPerformanceInfo', timestampUtc: ts, status: METRIC_STATUS.OBSERVED }),
    commitHeadroom: buildMetricEnvelope({ value: 8000, source: 'win32:GetPerformanceInfo', timestampUtc: ts, status: METRIC_STATUS.OBSERVED }),
    pagefileStatus: buildMetricEnvelope({ value: 3500, source: 'wmi:Win32_PageFileUsage', timestampUtc: ts, status: METRIC_STATUS.OBSERVED, diagnosticOnly: true }),
    dedicatedVramFree: buildMetricEnvelope({ value: 3000, source: 'nvidia-smi', timestampUtc: ts, status: METRIC_STATUS.OBSERVED }),
    sharedGpuMemory: buildMetricEnvelope({ value: 1200, source: 'wmi:GPUAdapterMemory', timestampUtc: ts, status: METRIC_STATUS.OBSERVED, diagnosticOnly: true }),
    processMemory: buildMetricEnvelope({ value: 100, source: 'win32:Get-Process', timestampUtc: ts, status: METRIC_STATUS.OBSERVED, processes: [] }),
  };
}

function makeFakeChild(pid = 99991) {
  const child = new EventEmitter();
  child.pid = pid;
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    return true;
  };
  return child;
}

describe('Unit Tests (Mocked): Runtime Supervisor', () => {
  test('owned-child startup, Job Object attach, and graceful cleanup', async () => {
    let alive = true;
    let jobAttached = false;
    const nowMs = 1797500000000;
    const admission = createResourceAdmissionController({
      telemetryProvider: () => makeHealthySnapshot(nowMs),
      nowMsFn: () => nowMs,
    });
    const child = makeFakeChild(55001);
    child.kill = () => {
      alive = false;
      return true;
    };

    const sup = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => child,
      inspectProcessFn: (pid) => (alive ? { exists: true, pid, executablePath: 'C:\\gov\\mock.exe', startTimeUtc: new Date(nowMs).toISOString() } : { exists: false }),
      attachJobObjectFn: () => {
        jobAttached = true;
        return true;
      },
      nowMsFn: () => nowMs,
    });

    const startRes = await sup.start({ profile: PROFILES.GPU_Q4, command: 'C:\\gov\\mock.exe' });
    assert.equal(startRes.ok, true);
    assert.equal(jobAttached, true);
    assert.equal(sup.getState(), SUPERVISOR_STATES.READY);

    const stopRes = await sup.shutdown();
    assert.equal(stopRes.outcome, CLEANUP_OUTCOMES.CLEANUP_VERIFIED);
    assert.equal(sup.getState(), SUPERVISOR_STATES.STOPPED);
  });

  test('startup failure, timeout, cancellation, and abnormal child exit', async () => {
    const nowMs = 1797500000000;
    const admission = createResourceAdmissionController({
      telemetryProvider: () => makeHealthySnapshot(nowMs),
      nowMsFn: () => nowMs,
    });

    // Timeout
    let alive = true;
    const child1 = makeFakeChild(55002);
    child1.kill = () => { alive = false; return true; };
    const sup1 = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => child1,
      inspectProcessFn: (pid) => (alive ? { exists: true, pid, executablePath: 'C:\\gov\\mock.exe', startTimeUtc: new Date(nowMs).toISOString() } : { exists: false }),
      gracefulStopTimeoutMs: 50,
    });
    const tRes = await sup1.start({ command: 'C:\\gov\\mock.exe', timeoutMs: 60, readyProbeFn: async () => false });
    assert.equal(tRes.ok, false);
    assert.equal(tRes.reason, 'STARTUP_TIMEOUT');

    // Cancellation
    const ac = new AbortController();
    ac.abort();
    const cRes = await sup1.start({ command: 'C:\\gov\\mock.exe', signal: ac.signal });
    assert.equal(cRes.ok, false);
    assert.equal(cRes.reason, 'CANCELLED');

    // Abnormal exit
    const child2 = makeFakeChild(55003);
    const sup2 = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => {
        setTimeout(() => child2.emit('exit', 1), 10);
        return child2;
      },
      inspectProcessFn: (pid) => ({ exists: true, pid, executablePath: 'C:\\gov\\mock.exe', startTimeUtc: new Date(nowMs).toISOString() }),
    });
    const eRes = await sup2.start({ command: 'C:\\gov\\mock.exe', timeoutMs: 500, readyProbeFn: async () => false });
    assert.equal(eRes.ok, false);
    assert.equal(eRes.reason, 'ABNORMAL_EXIT');
  });

  test('identity mismatch refuses termination and never kills external process', async () => {
    const nowMs = 1797500000000;
    let forcedCalled = false;
    const admission = createResourceAdmissionController({
      telemetryProvider: () => makeHealthySnapshot(nowMs),
      nowMsFn: () => nowMs,
    });
    let calls = 0;
    const child = makeFakeChild(55004);
    const sup = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => child,
      inspectProcessFn: (pid) => {
        calls += 1;
        if (calls === 1) {
          return { exists: true, pid, executablePath: 'C:\\gov\\mock.exe', startTimeUtc: new Date(nowMs).toISOString() };
        }
        // PID reused by an unrelated Owner app!
        return { exists: true, pid, executablePath: 'C:\\Windows\\notepad.exe', startTimeUtc: new Date(nowMs + 5000).toISOString() };
      },
      terminateProcessFn: () => {
        forcedCalled = true;
        return { terminated: true };
      },
      gracefulStopTimeoutMs: 40,
    });

    await sup.start({ command: 'C:\\gov\\mock.exe' });
    const stopRes = await sup.stop('test_mismatch');
    assert.equal(stopRes.outcome, CLEANUP_OUTCOMES.IDENTITY_MISMATCH_REFUSED);
    assert.equal(forcedCalled, false);
  });

  test('cleanup failure is recorded and resource pressure blocks new work', async () => {
    const nowMs = 1797500000000;
    let snap = makeHealthySnapshot(nowMs);
    const admission = createResourceAdmissionController({
      telemetryProvider: () => snap,
      nowMsFn: () => nowMs,
    });
    const child = makeFakeChild(55005);
    const sup = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => child,
      inspectProcessFn: (pid) => ({ exists: true, pid, executablePath: 'C:\\gov\\mock.exe', startTimeUtc: new Date(nowMs).toISOString() }),
      terminateProcessFn: () => ({ terminated: false, outcome: CLEANUP_OUTCOMES.CLEANUP_FAILED }),
      gracefulStopTimeoutMs: 40,
    });

    await sup.start({ command: 'C:\\gov\\mock.exe' });
    // Trigger RAM pressure
    snap = {
      ...makeHealthySnapshot(nowMs),
      physicalAvailRam: buildMetricEnvelope({ value: 900, source: 'win32:GlobalMemoryStatusEx', timestampUtc: new Date(nowMs).toISOString(), status: METRIC_STATUS.OBSERVED }),
    };

    const workRes = await sup.beforeWorkUnit({ profile: PROFILES.GPU_Q4 });
    assert.equal(workRes.ok, false);
    assert.equal(workRes.workBlocked, true);
    assert.equal(workRes.cleanup.outcome, CLEANUP_OUTCOMES.CLEANUP_FAILED);
    assert.equal(sup.getState(), SUPERVISOR_STATES.FAILED);
    assert.ok(sup.getAuditLog().some((e) => e.eventType === 'CLEANUP_FAILED'));
  });
});

describe('Windows Host Integration: Owned Child Lifecycle', { skip: process.platform !== 'win32' }, () => {
  test('spawns harmless Node child, verifies identity, terminates only owned child, and leaves sibling untouched', async () => {
    const nowMs = Date.now();
    const admission = createResourceAdmissionController({
      telemetryProvider: () => makeHealthySnapshot(nowMs),
      nowMsFn: () => nowMs,
    });

    // Spawn an independent non-owned sibling process to verify it is never touched
    const sibling = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
    try {
      const sup = createRuntimeSupervisor({
        admissionController: admission,
      });

      const startRes = await sup.start({
        profile: PROFILES.GPU_Q4,
        command: process.execPath,
        args: ['-e', 'setInterval(()=>{},1000)'],
        timeoutMs: 5000,
      });
      assert.equal(startRes.ok, true);
      assert.ok(startRes.pid > 0);
      assert.notEqual(startRes.pid, sibling.pid);

      const liveOwned = defaultInspectProcessWindows(startRes.pid);
      assert.equal(liveOwned.exists, true);

      const stopRes = await sup.shutdown();
      assert.equal(stopRes.outcome, CLEANUP_OUTCOMES.CLEANUP_VERIFIED);

      const postOwned = defaultInspectProcessWindows(startRes.pid);
      assert.equal(postOwned.exists, false);

      const liveSibling = defaultInspectProcessWindows(sibling.pid);
      assert.equal(liveSibling.exists, true);
    } finally {
      try {
        sibling.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  });
});
