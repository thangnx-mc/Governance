'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');

const { METRIC_STATUS, buildMetricEnvelope } = require('../src/resource-telemetry');
const { PROFILES, createResourceAdmissionController } = require('../src/resource-admission');
const {
  SUPERVISOR_STATES,
  PROCESS_INSPECT_STATUS,
  CLEANUP_OUTCOMES,
  defaultInspectProcessWindows,
  defaultTerminateVerifiedWindows,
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

describe('Unit Tests (Mocked): Runtime Supervisor & Fail-Closed Inspection', () => {
  test('3-state inspection distinguishes PowerShell unavailable, access denied, and malformed output as INSPECTION_ERROR', () => {
    const enoent = defaultInspectProcessWindows(1234, () => {
      const err = new Error('spawnSync powershell.exe ENOENT');
      err.code = 'ENOENT';
      throw err;
    });
    assert.equal(enoent.status, PROCESS_INSPECT_STATUS.INSPECTION_ERROR);
    assert.equal(enoent.errorCode, 'POWERSHELL_NOT_FOUND');

    const malformed = defaultInspectProcessWindows(1234, () => '{not-valid-json');
    assert.equal(malformed.status, PROCESS_INSPECT_STATUS.INSPECTION_ERROR);

    const accessDenied = defaultInspectProcessWindows(1234, () =>
      JSON.stringify({ status: 'INSPECTION_ERROR', exists: false, errorCode: 'POWERSHELL_INSPECT_EXCEPTION', error: 'Access is denied' })
    );
    assert.equal(accessDenied.status, PROCESS_INSPECT_STATUS.INSPECTION_ERROR);
  });

  test('startup fails closed when Job Object attachment fails or process identity is missing', async () => {
    const nowMs = 1797500000000;
    const admission = createResourceAdmissionController({
      telemetryProvider: () => makeHealthySnapshot(nowMs),
      nowMsFn: () => nowMs,
    });

    // Job Object attachment failure -> never READY
    let alive1 = true;
    const child1 = makeFakeChild(55010);
    child1.kill = () => { alive1 = false; return true; };
    const sup1 = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => child1,
      inspectProcessFn: (pid) => (alive1
        ? { status: PROCESS_INSPECT_STATUS.EXISTS, exists: true, pid, executablePath: 'C:\\gov\\mock.exe', startTimeUtc: new Date(nowMs).toISOString() }
        : { status: PROCESS_INSPECT_STATUS.NOT_FOUND, exists: false }),
      attachJobObjectFn: () => false,
      requireJobObject: true,
      nowMsFn: () => nowMs,
    });
    const res1 = await sup1.start({ command: 'C:\\gov\\mock.exe' });
    assert.equal(res1.ok, false);
    assert.equal(res1.reason, 'JOB_OBJECT_REQUIRED_FAILED');
    assert.notEqual(sup1.getState(), SUPERVISOR_STATES.READY);

    // Missing executablePath / startTimeUtc -> never fabricated, fails closed with IDENTITY_UNVERIFIED
    const child2 = makeFakeChild(55011);
    const sup2 = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => child2,
      inspectProcessFn: (pid) => ({ status: PROCESS_INSPECT_STATUS.EXISTS, exists: true, pid, executablePath: null, startTimeUtc: null }),
      requireJobObject: false,
      nowMsFn: () => nowMs,
    });
    const res2 = await sup2.start({ command: 'C:\\gov\\mock.exe' });
    assert.equal(res2.ok, false);
    assert.equal(res2.reason, 'IDENTITY_UNVERIFIED');
    assert.equal(child2.killed, true);
  });

  test('cleanup refuses INSPECTION_ERROR as CLEANUP_VERIFIED and detects PID reuse, exe mismatch, and start-time mismatch', async () => {
    const nowMs = 1797500000000;
    const admission = createResourceAdmissionController({
      telemetryProvider: () => makeHealthySnapshot(nowMs),
      nowMsFn: () => nowMs,
    });

    // 1. Inspection error during cleanup -> CLEANUP_VERIFICATION_FAILED (never CLEANUP_VERIFIED)
    let callIdx = 0;
    const childErr = makeFakeChild(55020);
    const supErr = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => childErr,
      inspectProcessFn: (pid) => {
        callIdx += 1;
        if (callIdx === 1) {
          return { status: PROCESS_INSPECT_STATUS.EXISTS, exists: true, pid, executablePath: 'C:\\gov\\mock.exe', startTimeUtc: new Date(nowMs).toISOString() };
        }
        return { status: PROCESS_INSPECT_STATUS.INSPECTION_ERROR, exists: false, errorCode: 'POWERSHELL_NOT_FOUND' };
      },
      requireJobObject: false,
      gracefulStopTimeoutMs: 20,
      nowMsFn: () => nowMs,
    });
    await supErr.start({ command: 'C:\\gov\\mock.exe' });
    const errClean = await supErr.stop('test_inspect_err');
    assert.equal(errClean.outcome, CLEANUP_OUTCOMES.CLEANUP_VERIFICATION_FAILED);
    assert.notEqual(errClean.outcome, CLEANUP_OUTCOMES.CLEANUP_VERIFIED);

    // 2. Exe mismatch (PID reuse) -> IDENTITY_MISMATCH_REFUSED, no forced kill
    let forced1 = false;
    let c2 = 0;
    const supExe = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => makeFakeChild(55021),
      inspectProcessFn: (pid) => {
        c2 += 1;
        if (c2 === 1) return { status: PROCESS_INSPECT_STATUS.EXISTS, exists: true, pid, executablePath: 'C:\\gov\\mock.exe', startTimeUtc: new Date(nowMs).toISOString() };
        return { status: PROCESS_INSPECT_STATUS.EXISTS, exists: true, pid, executablePath: 'C:\\Windows\\notepad.exe', startTimeUtc: new Date(nowMs).toISOString() };
      },
      terminateProcessFn: () => { forced1 = true; return { terminated: true }; },
      requireJobObject: false,
      gracefulStopTimeoutMs: 20,
      nowMsFn: () => nowMs,
    });
    await supExe.start({ command: 'C:\\gov\\mock.exe' });
    const rExe = await supExe.stop('exe_mismatch');
    assert.equal(rExe.outcome, CLEANUP_OUTCOMES.IDENTITY_MISMATCH_REFUSED);
    assert.equal(forced1, false);

    // 3. Start-time mismatch -> IDENTITY_MISMATCH_REFUSED, no forced kill
    let forced2 = false;
    let c3 = 0;
    const supTime = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => makeFakeChild(55022),
      inspectProcessFn: (pid) => {
        c3 += 1;
        if (c3 === 1) return { status: PROCESS_INSPECT_STATUS.EXISTS, exists: true, pid, executablePath: 'C:\\gov\\mock.exe', startTimeUtc: new Date(nowMs).toISOString() };
        return { status: PROCESS_INSPECT_STATUS.EXISTS, exists: true, pid, executablePath: 'C:\\gov\\mock.exe', startTimeUtc: new Date(nowMs + 60000).toISOString() };
      },
      terminateProcessFn: () => { forced2 = true; return { terminated: true }; },
      requireJobObject: false,
      gracefulStopTimeoutMs: 20,
      nowMsFn: () => nowMs,
    });
    await supTime.start({ command: 'C:\\gov\\mock.exe' });
    const rTime = await supTime.stop('start_time_mismatch');
    assert.equal(rTime.outcome, CLEANUP_OUTCOMES.IDENTITY_MISMATCH_REFUSED);
    assert.equal(forced2, false);

    // 4. Process already exited -> CLEANUP_VERIFIED
    let c4 = 0;
    const supExited = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => makeFakeChild(55023),
      inspectProcessFn: (pid) => {
        c4 += 1;
        if (c4 === 1) return { status: PROCESS_INSPECT_STATUS.EXISTS, exists: true, pid, executablePath: 'C:\\gov\\mock.exe', startTimeUtc: new Date(nowMs).toISOString() };
        return { status: PROCESS_INSPECT_STATUS.NOT_FOUND, exists: false };
      },
      requireJobObject: false,
      gracefulStopTimeoutMs: 20,
      nowMsFn: () => nowMs,
    });
    await supExited.start({ command: 'C:\\gov\\mock.exe' });
    const rExited = await supExited.stop('already_exited');
    assert.equal(rExited.outcome, CLEANUP_OUTCOMES.CLEANUP_VERIFIED);
  });
});

describe('Windows Host Integration: Real Job Object & Handle-Bound Identity Cleanup', { skip: process.platform !== 'win32' }, () => {
  test('default createRuntimeSupervisor attaches real Windows Job Object, verifies identity on handle, terminates owned child, and leaves sibling untouched', async () => {
    const nowMs = Date.now();
    const admission = createResourceAdmissionController({
      telemetryProvider: () => makeHealthySnapshot(nowMs),
      nowMsFn: () => nowMs,
    });

    const sibling = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
    try {
      // Default supervisor path (no custom spawnFn) -> uses real createWindowsJobProcessLauncher
      const sup = createRuntimeSupervisor({ admissionController: admission });

      const startRes = await sup.start({
        profile: PROFILES.GPU_Q4,
        command: process.execPath,
        args: ['-e', 'setInterval(()=>{},1000)'],
        timeoutMs: 8000,
      });
      assert.equal(startRes.ok, true);
      assert.equal(startRes.identity.jobObjectAttached, true);
      assert.equal(startRes.identity.inJobVerified, true);
      assert.ok(startRes.identity.executablePath);
      assert.ok(startRes.identity.startTimeUtc);
      assert.notEqual(startRes.pid, sibling.pid);

      // Verify handle-bound termination refuses to kill sibling if wrong identity is supplied
      const mismatchRes = defaultTerminateVerifiedWindows(sibling.pid, {
        pid: sibling.pid,
        executablePath: 'C:\\nonexistent\\wrong.exe',
        startTimeUtc: startRes.identity.startTimeUtc,
      });
      assert.equal(mismatchRes.terminated, false);
      assert.equal(mismatchRes.outcome, CLEANUP_OUTCOMES.IDENTITY_MISMATCH_REFUSED);

      // Verify clean shutdown of owned child via retained Job/process handle
      const stopRes = await sup.shutdown();
      assert.equal(stopRes.outcome, CLEANUP_OUTCOMES.CLEANUP_VERIFIED);

      const postOwned = defaultInspectProcessWindows(startRes.pid);
      assert.equal(postOwned.status, PROCESS_INSPECT_STATUS.NOT_FOUND);

      const liveSibling = defaultInspectProcessWindows(sibling.pid);
      assert.equal(liveSibling.status, PROCESS_INSPECT_STATUS.EXISTS);
    } finally {
      try {
        sibling.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  });
});
