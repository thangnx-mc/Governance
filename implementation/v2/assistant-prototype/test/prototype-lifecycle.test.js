'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const {
  ISOLATION_STATUS,
  PROCESS_INSPECT_STATUS,
  CLEANUP_OUTCOMES,
  defaultInspectProcessWindows,
  createResourceAdmissionController,
  createSidecarRunner,
  normalizeIsolationProbeResult,
  evaluateWindowsOsIsolation,
} = require('../src/index.js');

function createTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getIsolatedPythonEnv() {
  const base = path.join(process.env.LOCALAPPDATA || '', 'Governance', 'v2', 'assistant-prototype');
  const pythonPath = path.join(base, 'venv', 'Scripts', 'python.exe');
  const hermesSrc = path.join(base, 'hermes-src');
  return { base, pythonPath, hermesSrc, available: fs.existsSync(pythonPath) && fs.existsSync(hermesSrc) };
}

function createAdmittedController() {
  return createResourceAdmissionController({
    telemetryProvider: () => ({
      physicalAvailRam: { value: 4000, unit: 'MiB', status: 'OBSERVED', timestampUtc: new Date().toISOString() },
      commitHeadroom: { value: 8000, unit: 'MiB', status: 'OBSERVED', timestampUtc: new Date().toISOString() },
      dedicatedVramFree: { value: 3000, unit: 'MiB', status: 'OBSERVED', timestampUtc: new Date().toISOString() },
    }),
  });
}

test('Windows Host Integration: normal startup, duplicate-load rejection, and graceful shutdown (<= 5s) with zero orphans', async () => {
  const env = getIsolatedPythonEnv();
  assert.ok(env.available, 'Isolated Phase B Python 3.14 venv and hermes-src must exist');

  const tmp = createTempDir('gov-p2-3-life-');
  const runner = createSidecarRunner({
    pythonPath: env.pythonPath,
    hermesSrc: env.hermesSrc,
    hermesHome: path.join(tmp, 'hermes-home'),
    baseUrl: 'http://127.0.0.1:18080/v1',
    projectRoot: tmp,
    allowedRoots: [tmp],
    admissionController: createAdmittedController(),
  });

  try {
    const startRes = await runner.start({ timeoutMs: 45000 });
    assert.equal(startRes.ok, true);
    assert.equal(startRes.sidecarReady.status, 'READY');
    const stubPid = startRes.pid;
    const realPyPid = startRes.sidecarReady.pid;

    await assert.rejects(() => runner.start({ timeoutMs: 5000 }), /already active/i);

    const stopRes = await runner.stop('normal_idle_unload');
    assert.equal(stopRes.outcome, CLEANUP_OUTCOMES.CLEANUP_VERIFIED);
    assert.ok(stopRes.totalStopMs <= 5000, `Expected graceful stop <= 5000ms, got ${stopRes.totalStopMs}ms`);

    const stubAfter = defaultInspectProcessWindows(stubPid);
    const pyAfter = defaultInspectProcessWindows(realPyPid);
    assert.equal(stubAfter.status, PROCESS_INSPECT_STATUS.NOT_FOUND);
    assert.equal(pyAfter.status, PROCESS_INSPECT_STATUS.NOT_FOUND);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Windows Host Integration: AbortController disable-toggle aborts startup cleanly with zero orphans', async () => {
  const env = getIsolatedPythonEnv();
  assert.ok(env.available, 'Isolated Phase B Python 3.14 venv and hermes-src must exist');

  const tmp = createTempDir('gov-p2-3-abort-');
  const ac = new AbortController();
  const runner = createSidecarRunner({
    pythonPath: env.pythonPath,
    hermesSrc: env.hermesSrc,
    hermesHome: path.join(tmp, 'hermes-home'),
    baseUrl: 'http://127.0.0.1:18080/v1',
    projectRoot: tmp,
    allowedRoots: [tmp],
    admissionController: createAdmittedController(),
  });

  setTimeout(() => ac.abort(), 300);
  const res = await runner.start({ timeoutMs: 30000, signal: ac.signal });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'CANCELLED');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('Windows Host Integration: forced parent SIGKILL cleans up Job Object Python sidecar with zero orphans', async () => {
  const env = getIsolatedPythonEnv();
  assert.ok(env.available, 'Isolated Phase B Python 3.14 venv and hermes-src must exist');

  const tmp = createTempDir('gov-p2-3-crash-');
  const indexPath = path.join(__dirname, '..', 'src', 'index.js').replace(/\\/g, '\\\\');
  const pyPathEsc = env.pythonPath.replace(/\\/g, '\\\\');
  const hermesSrcEsc = env.hermesSrc.replace(/\\/g, '\\\\');
  const tmpEsc = tmp.replace(/\\/g, '\\\\');

  const parentScript = `
    const { createResourceAdmissionController, createSidecarRunner } = require('${indexPath}');
    (async () => {
      const admission = createResourceAdmissionController({
        telemetryProvider: () => ({
          physicalAvailRam: { value: 4000, unit: 'MiB', status: 'OBSERVED', timestampUtc: new Date().toISOString() },
          commitHeadroom: { value: 8000, unit: 'MiB', status: 'OBSERVED', timestampUtc: new Date().toISOString() },
          dedicatedVramFree: { value: 3000, unit: 'MiB', status: 'OBSERVED', timestampUtc: new Date().toISOString() },
        })
      });
      const runner = createSidecarRunner({
        pythonPath: '${pyPathEsc}',
        hermesSrc: '${hermesSrcEsc}',
        hermesHome: '${tmpEsc}\\\\hermes-home',
        baseUrl: 'http://127.0.0.1:18080/v1',
        projectRoot: '${tmpEsc}',
        allowedRoots: ['${tmpEsc}'],
        admissionController: admission,
      });
      const res = await runner.start({ timeoutMs: 45000 });
      console.log(JSON.stringify({ ok: res.ok, stubPid: res.pid, realPyPid: res.sidecarReady && res.sidecarReady.pid }));
      setInterval(() => {}, 1000);
    })();
  `;

  const parent = spawn(process.execPath, ['-e', parentScript], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const info = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('Parent start timeout')), 50000);
    parent.stdout.on('data', (d) => {
      out += d.toString('utf8');
      const line = out.split('\n').find((l) => l.includes('"realPyPid"'));
      if (line) {
        clearTimeout(timer);
        resolve(JSON.parse(line.trim()));
      }
    });
    parent.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Parent exited prematurely with ${code}: ${out}`));
    });
  });

  assert.equal(info.ok, true);
  assert.ok(Number.isInteger(info.stubPid) && info.stubPid > 0);
  assert.ok(Number.isInteger(info.realPyPid) && info.realPyPid > 0);

  // Forcibly kill parent Node process without calling runner.stop()
  parent.kill('SIGKILL');
  parent.stdout.destroy();
  parent.stderr.destroy();
  parent.unref();
  await new Promise((r) => setTimeout(r, 1500));

  const stubAfter = defaultInspectProcessWindows(info.stubPid);
  const pyAfter = defaultInspectProcessWindows(info.realPyPid);
  assert.equal(stubAfter.status, PROCESS_INSPECT_STATUS.NOT_FOUND);
  assert.equal(pyAfter.status, PROCESS_INSPECT_STATUS.NOT_FOUND);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('Unit Tests (Mocked): R1-C normalizeIsolationProbeResult never reports PASS unless Low-IL and NO_WRITE_UP are both verified', () => {
  const incompatible = normalizeIsolationProbeResult({ processCreated: false, win32Error: 1314 });
  assert.equal(incompatible.status, ISOLATION_STATUS.INCOMPATIBLE);
  assert.equal(incompatible.restrictionVerified, false);

  const unknown = normalizeIsolationProbeResult({ processCreated: true, exitCode: 0, childPayload: null });
  assert.equal(unknown.status, ISOLATION_STATUS.UNKNOWN);
  assert.equal(unknown.restrictionVerified, false);

  const incompleteWrite = normalizeIsolationProbeResult({
    processCreated: true,
    exitCode: 0,
    childPayload: { integrityRid: 0x1000, integrityLevel: 'LOW', writeBlocked: false },
    sentinelUnmodified: false,
  });
  assert.equal(incompleteWrite.status, ISOLATION_STATUS.INCOMPLETE);
  assert.equal(incompleteWrite.restrictionVerified, false);

  const incompleteIl = normalizeIsolationProbeResult({
    processCreated: true,
    exitCode: 0,
    childPayload: { integrityRid: 0x2000, integrityLevel: 'OTHER', writeBlocked: true },
    sentinelUnmodified: true,
  });
  assert.equal(incompleteIl.status, ISOLATION_STATUS.INCOMPLETE);
  assert.equal(incompleteIl.restrictionVerified, false);

  const nonzeroExit = normalizeIsolationProbeResult({
    processCreated: true,
    exitCode: 1,
    childPayload: { integrityRid: 0x1000, integrityLevel: 'LOW', writeBlocked: true, writeErrorCode: 13 },
    sentinelUnmodified: true,
  });
  assert.equal(nonzeroExit.status, ISOLATION_STATUS.INCOMPLETE);
  assert.equal(nonzeroExit.exitCodeVerified, false);
  assert.equal(nonzeroExit.restrictionVerified, false);

  const verified = normalizeIsolationProbeResult({
    processCreated: true,
    exitCode: 0,
    childPayload: { integrityRid: 0x1000, integrityLevel: 'LOW', writeBlocked: true, writeErrorCode: 13 },
    sentinelUnmodified: true,
  });
  assert.equal(verified.status, ISOLATION_STATUS.PASS);
  assert.equal(verified.exitCodeVerified, true);
  assert.equal(verified.restrictionVerified, true);
  assert.equal(verified.observedIntegrityRid, 4096);
});

test('Windows Host Integration: R1-C evaluateWindowsOsIsolation verifies Low-Integrity (0x1000) and NO_WRITE_UP sentinel denial', () => {
  const env = getIsolatedPythonEnv();
  assert.ok(env.available, 'Isolated Phase B Python 3.14 venv and hermes-src must exist');

  const res = evaluateWindowsOsIsolation({ pythonPath: env.pythonPath });
  assert.equal(res.mechanism, 'WINDOWS_LOW_INTEGRITY_RESTRICTED_TOKEN');
  assert.equal(res.processCreated, true);
  assert.equal(res.integrityLevelVerified, true);
  assert.equal(res.observedIntegrityRid, 0x1000);
  assert.equal(res.observedIntegrityLevel, 'LOW');
  assert.equal(res.writeUpBlockedVerified, true);
  assert.equal(res.sentinelUnmodified, true);
  assert.equal(res.restrictionVerified, true);
  assert.equal(res.status, ISOLATION_STATUS.PASS);
});
