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
  identitiesMatch,
  verifyResumeThreadResult,
  normalizeNativeInspectionPayload,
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

describe('Unit Tests (Mocked): Finding A — ResumeThread Verification', () => {
  test('1. Resume succeeds and startup proceeds to READY', async () => {
    const nowMs = 1797500000000;
    const admission = createResourceAdmissionController({
      telemetryProvider: () => makeHealthySnapshot(nowMs),
      nowMsFn: () => nowMs,
    });
    const child = makeFakeChild(56001);
    const sup = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => child,
      inspectProcessFn: (pid) => ({
        status: PROCESS_INSPECT_STATUS.EXISTS,
        exists: true,
        pid,
        executablePath: 'C:\\gov\\mock.exe',
        startTimeUtc: new Date(nowMs).toISOString(),
        creationFileTimeTicks: '134000000000000000',
      }),
      attachJobObjectFn: () => true,
      resumeFn: () => ({ resumeResult: 1, win32Error: 0 }),
      requireJobObject: true,
      nowMsFn: () => nowMs,
    });
    const res = await sup.start({ command: 'C:\\gov\\mock.exe' });
    assert.equal(res.ok, true);
    assert.equal(sup.getState(), SUPERVISOR_STATES.READY);
  });

  test('2-4. Resume returning 0xFFFFFFFF cannot produce READY, preserves Win32 error, and triggers safe owned-child cleanup', async () => {
    const nowMs = 1797500000000;
    const admission = createResourceAdmissionController({
      telemetryProvider: () => makeHealthySnapshot(nowMs),
      nowMsFn: () => nowMs,
    });
    let alive = true;
    const child = makeFakeChild(56002);
    child.kill = () => {
      alive = false;
      return true;
    };
    const sup = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => child,
      inspectProcessFn: (pid) => (alive
        ? { status: PROCESS_INSPECT_STATUS.EXISTS, exists: true, pid, executablePath: 'C:\\gov\\mock.exe', startTimeUtc: new Date(nowMs).toISOString() }
        : { status: PROCESS_INSPECT_STATUS.NOT_FOUND, exists: false }),
      attachJobObjectFn: () => true,
      resumeFn: () => ({ resumeResult: 0xFFFFFFFF, win32Error: 5 }),
      terminateProcessFn: () => {
        alive = false;
        return { terminated: true, outcome: CLEANUP_OUTCOMES.FORCED_TERMINATION };
      },
      requireJobObject: true,
      gracefulStopTimeoutMs: 40,
      nowMsFn: () => nowMs,
    });
    const res = await sup.start({ command: 'C:\\gov\\mock.exe' });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'RESUME_THREAD_FAILED');
    assert.equal(res.win32Error, 5);
    assert.equal(res.cleanup.outcome, CLEANUP_OUTCOMES.CLEANUP_VERIFIED);
    assert.notEqual(sup.getState(), SUPERVISOR_STATES.READY);
  });

  test('5. Resume failure + cleanup failure is explicitly reported as RESUME_FAILED_CLEANUP_FAILED', async () => {
    const nowMs = 1797500000000;
    const admission = createResourceAdmissionController({
      telemetryProvider: () => makeHealthySnapshot(nowMs),
      nowMsFn: () => nowMs,
    });
    const child = makeFakeChild(56003);
    const sup = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => child,
      inspectProcessFn: (pid) => ({
        status: PROCESS_INSPECT_STATUS.EXISTS,
        exists: true,
        pid,
        executablePath: 'C:\\gov\\mock.exe',
        startTimeUtc: new Date(nowMs).toISOString(),
      }),
      attachJobObjectFn: () => true,
      resumeFn: () => ({ resumeResult: 0xFFFFFFFF, win32Error: 6 }),
      terminateProcessFn: () => ({ terminated: false, outcome: CLEANUP_OUTCOMES.CLEANUP_FAILED }),
      requireJobObject: true,
      gracefulStopTimeoutMs: 20,
      nowMsFn: () => nowMs,
    });
    const res = await sup.start({ command: 'C:\\gov\\mock.exe' });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'RESUME_FAILED_CLEANUP_FAILED');
    assert.equal(res.win32Error, 6);
    assert.equal(res.cleanup.outcome, CLEANUP_OUTCOMES.CLEANUP_FAILED);
    assert.equal(sup.getState(), SUPERVISOR_STATES.FAILED);

    const direct = verifyResumeThreadResult({ resumeResult: 0xFFFFFFFF, win32Error: 5, cleanupFn: () => false });
    assert.equal(direct.ok, false);
    assert.equal(direct.cleanedUp, false);
  });
});

describe('Unit Tests (Mocked): Finding B — 3-State Native Process Inspection', () => {
  test('1-6. Distinguishes nonexistent PID, existing process, access denied, invalid handle, native API failure, and malformed payload', () => {
    const notFound = defaultInspectProcessWindows(999999, () =>
      JSON.stringify({ status: 'NOT_FOUND', exists: false, win32Error: 87 })
    );
    assert.equal(notFound.status, PROCESS_INSPECT_STATUS.NOT_FOUND);
    assert.equal(notFound.win32Error, 87);

    const exists = defaultInspectProcessWindows(1234, () =>
      JSON.stringify({
        status: 'EXISTS',
        exists: true,
        pid: 1234,
        executablePath: 'C:\\gov\\mock.exe',
        startTimeUtc: '2026-12-18T00:00:00.0000000Z',
        creationFileTimeTicks: '134000000000000000',
      })
    );
    assert.equal(exists.status, PROCESS_INSPECT_STATUS.EXISTS);
    assert.equal(exists.creationFileTimeTicks, '134000000000000000');

    const accessDenied = defaultInspectProcessWindows(4, () =>
      JSON.stringify({ status: 'INSPECTION_ERROR', exists: false, errorCode: 'ACCESS_DENIED', win32Error: 5 })
    );
    assert.equal(accessDenied.status, PROCESS_INSPECT_STATUS.INSPECTION_ERROR);
    assert.equal(accessDenied.errorCode, 'ACCESS_DENIED');
    assert.equal(accessDenied.win32Error, 5);

    const invalidHandle = defaultInspectProcessWindows(4, () =>
      JSON.stringify({ status: 'INSPECTION_ERROR', exists: false, errorCode: 'INVALID_HANDLE', win32Error: 6 })
    );
    assert.equal(invalidHandle.status, PROCESS_INSPECT_STATUS.INSPECTION_ERROR);
    assert.equal(invalidHandle.errorCode, 'INVALID_HANDLE');

    const apiFail = defaultInspectProcessWindows(1234, () => {
      const err = new Error('spawnSync powershell.exe ENOENT');
      err.code = 'ENOENT';
      throw err;
    });
    assert.equal(apiFail.status, PROCESS_INSPECT_STATUS.INSPECTION_ERROR);
    assert.equal(apiFail.errorCode, 'POWERSHELL_NOT_FOUND');

    const malformed = defaultInspectProcessWindows(1234, () => '{corrupt-json');
    assert.equal(malformed.status, PROCESS_INSPECT_STATUS.INSPECTION_ERROR);
    assert.equal(malformed.errorCode, 'INSPECTION_COMMAND_FAILED');

    // R3: incomplete EXISTS payloads (missing exe or creation time) must become INSPECTION_ERROR, never EXISTS or NOT_FOUND
    const noExe = defaultInspectProcessWindows(1234, () =>
      JSON.stringify({ status: 'EXISTS', exists: true, pid: 1234, executablePath: '', startTimeUtc: '2026-12-18T00:00:00.000Z', creationFileTimeTicks: '134000000000000000' })
    );
    assert.equal(noExe.status, PROCESS_INSPECT_STATUS.INSPECTION_ERROR);
    assert.equal(noExe.errorCode, 'INCOMPLETE_IDENTITY_FIELDS');

    const noTime = normalizeNativeInspectionPayload({ status: 'EXISTS', exists: true, pid: 1234, executablePath: 'C:\\gov\\mock.exe', startTimeUtc: null, creationFileTimeTicks: null });
    assert.equal(noTime.status, PROCESS_INSPECT_STATUS.INSPECTION_ERROR);
    assert.equal(noTime.errorCode, 'INCOMPLETE_IDENTITY_FIELDS');

    // R3: native API failure error-mapping contracts (image-path query, creation-time query, exit-code query)
    const imgFail = defaultInspectProcessWindows(1234, () =>
      JSON.stringify({ status: 'INSPECTION_ERROR', exists: false, errorCode: 'WIN32_QUERY_IMAGE_NAME_FAILED', win32Error: 122 })
    );
    assert.equal(imgFail.status, PROCESS_INSPECT_STATUS.INSPECTION_ERROR);
    assert.equal(imgFail.errorCode, 'WIN32_QUERY_IMAGE_NAME_FAILED');
    assert.equal(imgFail.win32Error, 122);

    const timeFail = defaultInspectProcessWindows(1234, () =>
      JSON.stringify({ status: 'INSPECTION_ERROR', exists: false, errorCode: 'WIN32_GET_PROCESS_TIMES_FAILED', win32Error: 5 })
    );
    assert.equal(timeFail.status, PROCESS_INSPECT_STATUS.INSPECTION_ERROR);
    assert.equal(timeFail.errorCode, 'WIN32_GET_PROCESS_TIMES_FAILED');
    assert.equal(timeFail.win32Error, 5);

    const exitFail = defaultInspectProcessWindows(1234, () =>
      JSON.stringify({ status: 'INSPECTION_ERROR', exists: false, errorCode: 'WIN32_GET_EXIT_CODE_FAILED', win32Error: 6 })
    );
    assert.equal(exitFail.status, PROCESS_INSPECT_STATUS.INSPECTION_ERROR);
    assert.equal(exitFail.errorCode, 'WIN32_GET_EXIT_CODE_FAILED');
    assert.equal(exitFail.win32Error, 6);
  });

  test('7. Inspection failure during cleanup cannot produce CLEANUP_VERIFIED', async () => {
    const nowMs = 1797500000000;
    const admission = createResourceAdmissionController({
      telemetryProvider: () => makeHealthySnapshot(nowMs),
      nowMsFn: () => nowMs,
    });
    let callIdx = 0;
    const sup = createRuntimeSupervisor({
      admissionController: admission,
      spawnFn: () => makeFakeChild(56010),
      inspectProcessFn: (pid) => {
        callIdx += 1;
        if (callIdx === 1) {
          return {
            status: PROCESS_INSPECT_STATUS.EXISTS,
            exists: true,
            pid,
            executablePath: 'C:\\gov\\mock.exe',
            startTimeUtc: new Date(nowMs).toISOString(),
          };
        }
        return { status: PROCESS_INSPECT_STATUS.INSPECTION_ERROR, exists: false, errorCode: 'ACCESS_DENIED', win32Error: 5 };
      },
      requireJobObject: false,
      gracefulStopTimeoutMs: 20,
      nowMsFn: () => nowMs,
    });
    await sup.start({ command: 'C:\\gov\\mock.exe' });
    const res = await sup.stop('inspect_fail');
    assert.equal(res.outcome, CLEANUP_OUTCOMES.CLEANUP_VERIFICATION_FAILED);
    assert.notEqual(res.outcome, CLEANUP_OUTCOMES.CLEANUP_VERIFIED);
  });
});

describe('Unit Tests (Mocked): Finding C — Exact Creation-Time Identity Verification', () => {
  const baseExpected = {
    pid: 7777,
    executablePath: 'C:\\Program Files\\nodejs\\node.exe',
    startTimeUtc: '2026-12-18T00:00:00.000Z',
    creationFileTimeTicks: '134000000000000000',
  };

  test('1. Same PID, same executable, exact creation time -> true', () => {
    assert.equal(
      identitiesMatch(baseExpected, {
        status: PROCESS_INSPECT_STATUS.EXISTS,
        exists: true,
        pid: 7777,
        executablePath: 'c:\\program files\\nodejs\\node.exe',
        startTimeUtc: '2026-12-18T00:00:00.000Z',
        creationFileTimeTicks: '134000000000000000',
      }),
      true
    );
  });

  test('2. Same PID, same executable, different creation time WITHIN 2 seconds -> REJECTED (false)', () => {
    // +500 ms within 2s window (ticks)
    assert.equal(
      identitiesMatch(baseExpected, {
        status: PROCESS_INSPECT_STATUS.EXISTS,
        exists: true,
        pid: 7777,
        executablePath: 'C:\\Program Files\\nodejs\\node.exe',
        startTimeUtc: '2026-12-18T00:00:00.500Z',
        creationFileTimeTicks: '134000000005000000',
      }),
      false
    );
    // +1 ms within 2s window (ISO fallback without ticks)
    assert.equal(
      identitiesMatch(
        { pid: 7777, executablePath: 'C:\\Program Files\\nodejs\\node.exe', startTimeUtc: '2026-12-18T00:00:00.000Z' },
        { status: PROCESS_INSPECT_STATUS.EXISTS, exists: true, pid: 7777, executablePath: 'C:\\Program Files\\nodejs\\node.exe', startTimeUtc: '2026-12-18T00:00:00.001Z' }
      ),
      false
    );
  });

  test('3. Same PID, same executable, creation time outside 2 seconds -> false', () => {
    assert.equal(
      identitiesMatch(baseExpected, {
        status: PROCESS_INSPECT_STATUS.EXISTS,
        exists: true,
        pid: 7777,
        executablePath: 'C:\\Program Files\\nodejs\\node.exe',
        startTimeUtc: '2026-12-18T00:01:00.000Z',
        creationFileTimeTicks: '134000006000000000',
      }),
      false
    );
  });

  test('4. Same PID, different executable -> false', () => {
    assert.equal(
      identitiesMatch(baseExpected, {
        status: PROCESS_INSPECT_STATUS.EXISTS,
        exists: true,
        pid: 7777,
        executablePath: 'C:\\Windows\\System32\\notepad.exe',
        startTimeUtc: '2026-12-18T00:00:00.000Z',
        creationFileTimeTicks: '134000000000000000',
      }),
      false
    );
  });

  test('5. Missing or invalid creation time -> false', () => {
    assert.equal(
      identitiesMatch(baseExpected, {
        status: PROCESS_INSPECT_STATUS.EXISTS,
        exists: true,
        pid: 7777,
        executablePath: 'C:\\Program Files\\nodejs\\node.exe',
        startTimeUtc: null,
        creationFileTimeTicks: null,
      }),
      false
    );
    assert.equal(
      identitiesMatch(
        { pid: 7777, executablePath: 'C:\\Program Files\\nodejs\\node.exe', startTimeUtc: 'not-a-timestamp' },
        { status: PROCESS_INSPECT_STATUS.EXISTS, exists: true, pid: 7777, executablePath: 'C:\\Program Files\\nodejs\\node.exe', startTimeUtc: 'not-a-timestamp' }
      ),
      false
    );
  });
});

describe('Windows Host Integration: Native Inspection, Real Job Object & Exact Handle Cleanup', { skip: process.platform !== 'win32' }, () => {
  test('native Win32 process inspection distinguishes self (EXISTS), nonexistent PID (NOT_FOUND), and System PID 4 (INSPECTION_ERROR ACCESS_DENIED)', () => {
    const self = defaultInspectProcessWindows(process.pid);
    assert.equal(self.status, PROCESS_INSPECT_STATUS.EXISTS);
    assert.equal(self.pid, process.pid);
    assert.ok(self.executablePath);
    assert.ok(self.creationFileTimeTicks);

    const missing = defaultInspectProcessWindows(99999999);
    assert.equal(missing.status, PROCESS_INSPECT_STATUS.NOT_FOUND);
    assert.equal(missing.win32Error, 87);

    const sys = defaultInspectProcessWindows(4);
    assert.equal(sys.status, PROCESS_INSPECT_STATUS.INSPECTION_ERROR);
    assert.equal(sys.errorCode, 'ACCESS_DENIED');
    assert.equal(sys.win32Error, 5);
  });

  test('default createRuntimeSupervisor attaches real Windows Job Object, resumes suspended child, verifies exact FILETIME identity, terminates owned child, and leaves sibling untouched', async () => {
    const nowMs = Date.now();
    const admission = createResourceAdmissionController({
      telemetryProvider: () => makeHealthySnapshot(nowMs),
      nowMsFn: () => nowMs,
    });

    const sibling = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
    try {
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
      assert.ok(startRes.identity.creationFileTimeTicks);
      assert.notEqual(startRes.pid, sibling.pid);

      // Handle-bound termination must refuse if wrong FILETIME/exe is supplied (even on live sibling)
      const mismatchRes = defaultTerminateVerifiedWindows(sibling.pid, {
        pid: sibling.pid,
        executablePath: process.execPath,
        creationFileTimeTicks: '1',
      });
      assert.equal(mismatchRes.terminated, false);
      assert.equal(mismatchRes.outcome, CLEANUP_OUTCOMES.IDENTITY_MISMATCH_REFUSED);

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
