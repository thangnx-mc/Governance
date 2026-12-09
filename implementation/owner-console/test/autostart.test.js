const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { provisionRoleCredential, readAndDecryptRoleFile } = require('../../extension-host/src/dpapi');
const { createOwnerConsoleServer } = require('../src/server');
const { createAutostartCoordinator } = require('../src/autostart-coordinator');
const { LIFECYCLE_STATES } = require('../src/broker-supervisor');
const { inspectWindowsProcess, terminateProcessByPid } = require('../src/windows-inspect');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function httpRequest(port, method, reqPath, headers = {}, bodyObj = undefined) {
  return new Promise((resolve, reject) => {
    const bodyBuf = bodyObj !== undefined ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
    const reqHeaders = {
      host: `127.0.0.1:${port}`,
      ...(bodyBuf && !headers['content-type'] ? { 'content-type': 'application/json' } : {}),
      ...(bodyBuf ? { 'content-length': bodyBuf.length } : {}),
      ...headers,
    };
    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(raw); } catch {}
          resolve({ statusCode: res.statusCode, headers: res.headers, raw, json });
        });
      }
    );
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function createMockSupervisor(initial = {}) {
  const state = {
    lifecycleState: initial.state || LIFECYCLE_STATES.STOPPED,
    ownership: initial.ownership || 'NONE',
    pid: initial.pid || null,
    port: initial.port || 5761,
    credentialsOk: initial.credentialsOk !== undefined ? initial.credentialsOk : true,
    health: initial.health !== undefined ? initial.health : null,
    lastOperation: initial.lastOperation || null,
    lastError: initial.lastError || null,
    staleLock: initial.staleLock || null,
    portConflict: initial.portConflict || null,
    startCalls: 0,
    stopCalls: 0,
    restartCalls: 0,
    failStart: initial.failStart || false,
    failStop: initial.failStop || false,
    failRestart: initial.failRestart || false,
    startDelayMs: initial.startDelayMs || 0,
    throwOnStatus: initial.throwOnStatus || null,
  };

  async function getStatus() {
    if (state.throwOnStatus) {
      throw state.throwOnStatus;
    }
    return {
      checkedAt: new Date().toISOString(),
      state: state.lifecycleState,
      ownership: state.ownership,
      port: state.port,
      host: '127.0.0.1',
      pid: state.pid,
      health: state.health,
      staleLock: state.staleLock,
      portConflict: state.portConflict,
      credentialsOk: state.credentialsOk,
      lastOperation: state.lastOperation,
      lastError: state.lastError,
      recoveryGuidance: state.lastError ? state.lastError.message : null,
    };
  }

  async function startBrokerProcess() {
    state.startCalls += 1;
    if (state.startDelayMs > 0) {
      state.lifecycleState = LIFECYCLE_STATES.STARTING;
      await new Promise((r) => setTimeout(r, state.startDelayMs));
    }
    if (state.failStart) {
      state.lifecycleState = LIFECYCLE_STATES.ERROR;
      state.lastError = { code: 'BROKER_START_FAILED', message: 'Simulated start failure' };
      return { ok: false, statusCode: 500, code: 'BROKER_START_FAILED', error: 'Simulated start failure', status: await getStatus() };
    }
    state.lifecycleState = LIFECYCLE_STATES.RUNNING_SUPERVISED;
    state.ownership = 'SUPERVISED';
    state.pid = 42424;
    state.health = { ok: true, paused: false, count: 0 };
    state.lastOperation = { action: 'start', status: 'SUCCESS' };
    state.lastError = null;
    return { ok: true, statusCode: 200, status: await getStatus() };
  }

  async function stopBrokerProcess() {
    state.stopCalls += 1;
    if (state.failStop) {
      return { ok: false, statusCode: 409, code: 'STOP_FAILED', error: 'Simulated stop failure', status: await getStatus() };
    }
    state.lifecycleState = LIFECYCLE_STATES.STOPPED;
    state.ownership = 'NONE';
    state.pid = null;
    state.health = null;
    state.lastOperation = { action: 'stop', status: 'SUCCESS' };
    return { ok: true, statusCode: 200, status: await getStatus() };
  }

  async function restartBrokerProcess() {
    state.restartCalls += 1;
    if (state.failRestart) {
      return { ok: false, statusCode: 500, code: 'RESTART_FAILED', error: 'Simulated restart failure', status: await getStatus() };
    }
    state.lifecycleState = LIFECYCLE_STATES.RUNNING_SUPERVISED;
    state.ownership = 'SUPERVISED';
    state.pid = 42425;
    state.health = { ok: true, paused: false, count: 0 };
    state.lastOperation = { action: 'restart', status: 'SUCCESS' };
    return { ok: true, statusCode: 200, status: await getStatus() };
  }

  return {
    state,
    LIFECYCLE_STATES,
    getStatus,
    getCredentialsStatus: async () => ({ ok: state.credentialsOk }),
    getOwnerTokenForHealth: async () => null,
    startBrokerProcess,
    stopBrokerProcess,
    restartBrokerProcess,
    adoptExternalBroker: async () => ({ ok: true, statusCode: 200, status: await getStatus() }),
    recoverStaleLock: async () => ({ ok: true, statusCode: 200, status: await getStatus() }),
  };
}

async function authenticateWithPipe(port, pipePath) {
  const pipeRes = await new Promise((resolve, reject) => {
    const sock = net.createConnection(pipePath);
    let raw = '';
    sock.setEncoding('utf8');
    sock.on('data', (c) => { raw += c; if (raw.includes('\n')) sock.end(); });
    sock.on('end', () => resolve(JSON.parse(raw.trim())));
    sock.on('error', reject);
  });
  const ex = await httpRequest(port, 'POST', '/api/auth/bootstrap', { origin: `http://127.0.0.1:${port}` }, { code: pipeRes.code });
  assert.equal(ex.statusCode, 200);
  const setCookie = Array.isArray(ex.headers['set-cookie']) ? ex.headers['set-cookie'][0] : ex.headers['set-cookie'];
  return { cookie: setCookie.split(';')[0], csrfToken: ex.json.csrfToken };
}

test('GOV-P2-4.2: Coordinator state, single-flight autostart, reuse, fail-closed unsafe states, manualStopFlags, and concurrency', async () => {
  // 1. Fresh server session initializes all manual-stop flags to false & 19. MCP/Extension remain UNKNOWN
  const sup1 = createMockSupervisor({ state: LIFECYCLE_STATES.STOPPED });
  const coord1 = createAutostartCoordinator({ supervisor: sup1 });
  assert.deepEqual(coord1.getManualStopFlags(), { broker: false, mcp: false, extension: false });
  const initialComp = await coord1.getComponentsStatus();
  assert.equal(initialComp.components.mcp.state, 'STOPPED');
  assert.equal(initialComp.components.mcp.healthVerified, false);
  assert.equal(initialComp.components.extension.state, 'STOPPED');
  assert.equal(initialComp.components.extension.healthVerified, false);

  // 2 & 3. Auto-start from STOPPED invokes Supervisor start once; concurrent autostart deduplicates
  const supSlow = createMockSupervisor({ state: LIFECYCLE_STATES.STOPPED, startDelayMs: 60 });
  const coordSlow = createAutostartCoordinator({ supervisor: supSlow });
  const [a1, a2, a3] = await Promise.all([coordSlow.runAutostart(), coordSlow.runAutostart(), coordSlow.runAutostart()]);
  assert.equal(a1.ok, true);
  assert.equal(a2.ok, true);
  assert.equal(a3.ok, true);
  assert.equal(supSlow.state.startCalls, 1);
  assert.equal(a1.components.broker.state, LIFECYCLE_STATES.RUNNING_SUPERVISED);

  // 4. Already-running RUNNING_SUPERVISED Broker is reused
  const supRunning = createMockSupervisor({
    state: LIFECYCLE_STATES.RUNNING_SUPERVISED,
    ownership: 'SUPERVISED',
    pid: 1111,
    health: { ok: true },
  });
  const coordRunning = createAutostartCoordinator({ supervisor: supRunning });
  const rRunning = await coordRunning.runAutostart();
  assert.equal(rRunning.ok, true);
  assert.equal(rRunning.broker.action, 'reused_supervised');
  assert.equal(supRunning.state.startCalls, 0);

  // 5. Verified ATTACHED_EXTERNAL Broker is reused without taking ownership
  const supExt = createMockSupervisor({
    state: LIFECYCLE_STATES.ATTACHED_EXTERNAL,
    ownership: 'EXTERNAL',
    pid: 2222,
    health: { ok: true },
  });
  const coordExt = createAutostartCoordinator({ supervisor: supExt });
  const rExt = await coordExt.runAutostart();
  assert.equal(rExt.ok, true);
  assert.equal(rExt.broker.action, 'reused_external');
  assert.equal(rExt.components.broker.ownership, 'EXTERNAL');
  assert.equal(supExt.state.startCalls, 0);

  // 6 & 7. STALE_LOCK_DETECTED, PORT_CONFLICT, CREDENTIAL_ERROR, and inspection failures fail closed
  for (const unsafe of [
    { state: LIFECYCLE_STATES.STALE_LOCK_DETECTED, lastError: { code: 'STALE_LOCK_DETECTED', message: 'Stale lock found' } },
    { state: LIFECYCLE_STATES.PORT_CONFLICT, lastError: { code: 'PORT_CONFLICT', message: 'Port conflict' } },
    { state: LIFECYCLE_STATES.CREDENTIAL_ERROR, credentialsOk: false, lastError: { code: 'CREDENTIAL_NOT_PROVISIONED', message: 'Missing DPAPI' } },
  ]) {
    const supUnsafe = createMockSupervisor(unsafe);
    const coordUnsafe = createAutostartCoordinator({ supervisor: supUnsafe });
    const resUnsafe = await coordUnsafe.runAutostart();
    assert.equal(resUnsafe.ok, false);
    assert.equal(resUnsafe.broker.action, 'blocked_unsafe_state');
    assert.equal(resUnsafe.components.broker.state, unsafe.state);
    assert.equal(supUnsafe.state.startCalls, 0);
  }
  const supThrow = createMockSupervisor({ throwOnStatus: new Error('PROCESS_INSPECTION_FAILED') });
  const coordThrow = createAutostartCoordinator({ supervisor: supThrow });
  const resThrow = await coordThrow.runAutostart();
  assert.equal(resThrow.ok, false);
  assert.equal(resThrow.broker.action, 'autostart_exception');

  // 8-13. Manual Stop/Start/Restart flag transitions (success vs failure)
  const supFlag = createMockSupervisor({ state: LIFECYCLE_STATES.RUNNING_SUPERVISED, ownership: 'SUPERVISED', health: { ok: true } });
  const coordFlag = createAutostartCoordinator({ supervisor: supFlag });

  // 9. Failed Stop does NOT set flag
  supFlag.state.failStop = true;
  const failStop = await coordFlag.runBrokerAction('stop', () => supFlag.stopBrokerProcess());
  assert.equal(failStop.ok, false);
  assert.equal(coordFlag.getManualStopFlags().broker, false);

  // 8. Successful Stop sets flag
  supFlag.state.failStop = false;
  const okStop = await coordFlag.runBrokerAction('stop', () => supFlag.stopBrokerProcess());
  assert.equal(okStop.ok, true);
  assert.equal(coordFlag.getManualStopFlags().broker, true);

  // 10. Auto-start after manual Stop does NOT restart Broker
  const skipAuto = await coordFlag.runAutostart();
  assert.equal(skipAuto.ok, true);
  assert.equal(skipAuto.broker.action, 'skipped_manual_stop');
  assert.equal(supFlag.state.startCalls, 0);

  // 13. Failed Start/Restart does NOT clear flag
  supFlag.state.failStart = true;
  const failStart = await coordFlag.runBrokerAction('start', () => supFlag.startBrokerProcess());
  assert.equal(failStart.ok, false);
  assert.equal(coordFlag.getManualStopFlags().broker, true);

  supFlag.state.failRestart = true;
  const failRestart = await coordFlag.runBrokerAction('restart', () => supFlag.restartBrokerProcess());
  assert.equal(failRestart.ok, false);
  assert.equal(coordFlag.getManualStopFlags().broker, true);

  // 11. Successful Start clears flag
  supFlag.state.failStart = false;
  const okStart = await coordFlag.runBrokerAction('start', () => supFlag.startBrokerProcess());
  assert.equal(okStart.ok, true);
  assert.equal(coordFlag.getManualStopFlags().broker, false);

  // Set flag again, then 12. Successful Restart clears flag
  await coordFlag.runBrokerAction('stop', () => supFlag.stopBrokerProcess());
  assert.equal(coordFlag.getManualStopFlags().broker, true);
  supFlag.state.failRestart = false;
  const okRestart = await coordFlag.runBrokerAction('restart', () => supFlag.restartBrokerProcess());
  assert.equal(okRestart.ok, true);
  assert.equal(coordFlag.getManualStopFlags().broker, false);

  // 16. Concurrent manual Stop during slow getStatus/autostart cannot trigger unintended Broker start
  const supRace = createMockSupervisor({ state: LIFECYCLE_STATES.STOPPED });
  let releaseStatus;
  const origGetStatus = supRace.getStatus;
  let firstCall = true;
  supRace.getStatus = async () => {
    if (firstCall) {
      firstCall = false;
      await new Promise((r) => { releaseStatus = r; });
    }
    return origGetStatus();
  };
  const coordRace = createAutostartCoordinator({ supervisor: supRace });
  const autoP = coordRace.runAutostart();
  await new Promise((r) => setTimeout(r, 20));
  const stopP = coordRace.runBrokerAction('stop', () => supRace.stopBrokerProcess());
  releaseStatus();
  const [autoRaceRes, stopRaceRes] = await Promise.all([autoP, stopP]);
  assert.equal(stopRaceRes.ok, true);
  assert.equal(autoRaceRes.broker.action, 'skipped_manual_stop');
  assert.equal(supRace.state.startCalls, 0);
  assert.equal(coordRace.getManualStopFlags().broker, true);
});

test('GOV-P2-4.2: Lifecycle API security (401/403), route integration, UI close/reopen flag preservation, and fresh server reset', async () => {
  const port1 = await getFreePort();
  const sup1 = createMockSupervisor({ state: LIFECYCLE_STATES.STOPPED, startDelayMs: 40 });
  const srv1 = createOwnerConsoleServer({
    port: port1,
    brokerPort: await getFreePort(),
    brokerSupervisor: sup1,
    bridgeProbes: null,
    autoStartOnLaunch: true,
    useLegacyNodePipeForTest: true,
  });
  const info1 = await srv1.start();

  try {
    const auth = await authenticateWithPipe(port1, info1.bootstrapPipePath);
    await info1.coordinator.waitForIdle();

    // 18. Unauthenticated, bad-Origin, and invalid-CSRF requests rejected
    assert.equal((await httpRequest(port1, 'GET', '/api/lifecycle/components')).statusCode, 401);
    assert.equal((await httpRequest(port1, 'POST', '/api/lifecycle/autostart', { origin: `http://127.0.0.1:${port1}` }, {})).statusCode, 401);
    assert.equal((await httpRequest(port1, 'POST', '/api/lifecycle/autostart', { cookie: auth.cookie, origin: 'https://evil.example', 'x-governance-csrf': auth.csrfToken }, {})).statusCode, 403);
    assert.equal((await httpRequest(port1, 'POST', '/api/lifecycle/autostart', { cookie: auth.cookie, origin: `http://127.0.0.1:${port1}`, 'x-governance-csrf': 'wrong' }, {})).statusCode, 403);

    // 17. GET /api/lifecycle/components returns truthful states and capabilities
    const comp1 = await httpRequest(port1, 'GET', '/api/lifecycle/components', { cookie: auth.cookie });
    assert.equal(comp1.statusCode, 200);
    assert.equal(comp1.json.manualStopFlags.broker, false);
    assert.equal(comp1.json.components.broker.state, LIFECYCLE_STATES.RUNNING_SUPERVISED);
    assert.equal(comp1.json.components.broker.healthVerified, true);
    assert.deepEqual(comp1.json.components.broker.capabilities, { canStart: false, canStop: true, canRestart: true });
    assert.equal(comp1.json.components.mcp.state, 'STOPPED');
    assert.equal(comp1.json.components.extension.state, 'STOPPED');

    // Manual Stop via API sets manualStopFlags.broker = true
    const stopRes = await httpRequest(
      port1,
      'POST',
      '/api/broker/stop',
      { cookie: auth.cookie, origin: `http://127.0.0.1:${port1}`, 'x-governance-csrf': auth.csrfToken },
      { confirm: true }
    );
    assert.equal(stopRes.statusCode, 200);

    // 15. Reopening UI (new session/page load against same backend) preserves manualStopFlags and keeps Broker stopped
    const auth2 = await authenticateWithPipe(port1, info1.bootstrapPipePath);
    const compAfterReopen = await httpRequest(port1, 'GET', '/api/lifecycle/components', { cookie: auth2.cookie });
    assert.equal(compAfterReopen.json.manualStopFlags.broker, true);
    assert.equal(compAfterReopen.json.components.broker.state, LIFECYCLE_STATES.STOPPED);

    const autoAfterStop = await httpRequest(
      port1,
      'POST',
      '/api/lifecycle/autostart',
      { cookie: auth2.cookie, origin: `http://127.0.0.1:${port1}`, 'x-governance-csrf': auth2.csrfToken },
      {}
    );
    assert.equal(autoAfterStop.statusCode, 200);
    assert.equal(autoAfterStop.json.broker.action, 'skipped_manual_stop');
    assert.equal(sup1.state.startCalls, 1);
  } finally {
    await info1.close();
  }

  // 14. Fresh Owner Console server instance resets manualStopFlags and auto-starts Broker again
  const port2 = await getFreePort();
  const sup2 = createMockSupervisor({ state: LIFECYCLE_STATES.STOPPED });
  const srv2 = createOwnerConsoleServer({
    port: port2,
    brokerPort: await getFreePort(),
    brokerSupervisor: sup2,
    autoStartOnLaunch: true,
    useLegacyNodePipeForTest: true,
  });
  const info2 = await srv2.start();
  try {
    const authFresh = await authenticateWithPipe(port2, info2.bootstrapPipePath);
    await info2.coordinator.waitForIdle();
    const compFresh = await httpRequest(port2, 'GET', '/api/lifecycle/components', { cookie: authFresh.cookie });
    assert.equal(compFresh.statusCode, 200);
    assert.equal(compFresh.json.manualStopFlags.broker, false);
    assert.equal(compFresh.json.components.broker.state, LIFECYCLE_STATES.RUNNING_SUPERVISED);
    assert.equal(sup2.state.startCalls, 1);
  } finally {
    await info2.close();
  }
});

test('GOV-P2-4.2-WIN: Real Windows DPAPI Auto-start All, External Broker Reuse, Manual Stop Preservation, and Fresh Launch Reset', async () => {
  const tmpRoot = makeTempDir('gov-p2-4-2-win-');
  const stateDir = path.join(tmpRoot, 'state');
  const credDir = path.join(tmpRoot, 'creds');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(credDir, { recursive: true });

  const ownCred = await provisionRoleCredential('owner', { dir: credDir });
  const wrkCred = await provisionRoleCredential('worker', { dir: credDir });
  const petCred = await provisionRoleCredential('pet', { dir: credDir });
  await provisionRoleCredential('extension', { dir: credDir });
  const ownerToken = await readAndDecryptRoleFile('owner', ownCred.filePath);
  const workerToken = await readAndDecryptRoleFile('worker', wrkCred.filePath);
  const petToken = await readAndDecryptRoleFile('pet', petCred.filePath);

  const brokerPort = await getFreePort();
  const consolePort1 = await getFreePort();
  let spawnedBrokerPid = null;
  let extBroker = null;

  const srv1 = createOwnerConsoleServer({
    port: consolePort1,
    brokerPort,
    stateDir,
    credentialDir: credDir,
    autoStartOnLaunch: true,
  });
  const info1 = await srv1.start();

  try {
    const auth = await authenticateWithPipe(consolePort1, info1.bootstrapPipePath);
    await info1.coordinator.waitForIdle();

    const comp = await httpRequest(consolePort1, 'GET', '/api/lifecycle/components', { cookie: auth.cookie });
    assert.equal(comp.statusCode, 200);
    assert.equal(comp.json.manualStopFlags.broker, false);
    assert.equal(comp.json.components.broker.state, LIFECYCLE_STATES.RUNNING_SUPERVISED);
    assert.equal(comp.json.components.broker.healthVerified, true);
    spawnedBrokerPid = comp.json.components.broker.pid;
    assert.ok(Number.isInteger(spawnedBrokerPid) && spawnedBrokerPid > 0);
    assert.equal((await inspectWindowsProcess(spawnedBrokerPid)).status, 'FOUND');

    // Manual Stop stops real Broker and keeps it stopped across autostart re-runs
    const stopRes = await httpRequest(
      consolePort1,
      'POST',
      '/api/broker/stop',
      { cookie: auth.cookie, origin: `http://127.0.0.1:${consolePort1}`, 'x-governance-csrf': auth.csrfToken },
      { confirm: true }
    );
    assert.equal(stopRes.statusCode, 200);
    assert.equal((await inspectWindowsProcess(spawnedBrokerPid)).status, 'NOT_FOUND');
    spawnedBrokerPid = null;

    const autoSkipped = await httpRequest(
      consolePort1,
      'POST',
      '/api/lifecycle/autostart',
      { cookie: auth.cookie, origin: `http://127.0.0.1:${consolePort1}`, 'x-governance-csrf': auth.csrfToken },
      {}
    );
    assert.equal(autoSkipped.statusCode, 200);
    assert.equal(autoSkipped.json.broker.action, 'skipped_manual_stop');
    assert.equal(autoSkipped.json.components.broker.state, LIFECYCLE_STATES.STOPPED);
  } finally {
    await info1.close();
  }

  // Fresh Owner Console instance resets manualStopFlags and auto-starts real Broker again
  const consolePort2 = await getFreePort();
  const srv2 = createOwnerConsoleServer({
    port: consolePort2,
    brokerPort,
    stateDir,
    credentialDir: credDir,
    autoStartOnLaunch: true,
  });
  const info2 = await srv2.start();
  try {
    const auth2 = await authenticateWithPipe(consolePort2, info2.bootstrapPipePath);
    await info2.coordinator.waitForIdle();
    const comp2 = await httpRequest(consolePort2, 'GET', '/api/lifecycle/components', { cookie: auth2.cookie });
    assert.equal(comp2.json.manualStopFlags.broker, false);
    assert.equal(comp2.json.components.broker.state, LIFECYCLE_STATES.RUNNING_SUPERVISED);
    spawnedBrokerPid = comp2.json.components.broker.pid;

    const stop2 = await httpRequest(
      consolePort2,
      'POST',
      '/api/broker/stop',
      { cookie: auth2.cookie, origin: `http://127.0.0.1:${consolePort2}`, 'x-governance-csrf': auth2.csrfToken },
      { confirm: true }
    );
    assert.equal(stop2.statusCode, 200);
    assert.equal((await inspectWindowsProcess(spawnedBrokerPid)).status, 'NOT_FOUND');
    spawnedBrokerPid = null;
  } finally {
    await info2.close();
  }

  // Pre-existing external Broker (real broker.js process) is safely reused as ATTACHED_EXTERNAL on Auto-start All
  const brokerScript = path.resolve(__dirname, '..', '..', 'broker', 'src', 'broker.js');
  let info3 = null;
  try {
    extBroker = spawn(process.execPath, [brokerScript], {
      cwd: path.resolve(__dirname, '..', '..', 'broker'),
      env: {
        ...process.env,
        BROKER_PORT: String(brokerPort),
        BROKER_STATE_DIR: stateDir,
        BROKER_OWNER_TOKEN: ownerToken,
        BROKER_API_TOKEN: workerToken,
        BROKER_PET_TOKEN: petToken,
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let extReady = false;
    for (let i = 0; i < 40; i++) {
      try {
        const h = await httpRequest(brokerPort, 'GET', '/health', { authorization: `Bearer ${ownerToken}` });
        if (h.statusCode === 200) {
          extReady = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(extReady, true, 'External broker /health must become ready');

    const consolePort3 = await getFreePort();
    const srv3 = createOwnerConsoleServer({
      port: consolePort3,
      brokerPort,
      stateDir,
      credentialDir: credDir,
      autoStartOnLaunch: true,
    });
    info3 = await srv3.start();
    const auth3 = await authenticateWithPipe(consolePort3, info3.bootstrapPipePath);
    await info3.coordinator.waitForIdle();
    const comp3 = await httpRequest(consolePort3, 'GET', '/api/lifecycle/components', { cookie: auth3.cookie });
    assert.equal(comp3.json.components.broker.state, LIFECYCLE_STATES.ATTACHED_EXTERNAL, JSON.stringify(comp3.json.components.broker));
    assert.equal(comp3.json.components.broker.ownership, 'ATTACHED_EXTERNAL');
    assert.equal(comp3.json.components.broker.healthVerified, true);
  } finally {
    if (info3) await info3.close();
    if (extBroker && extBroker.pid) {
      try { await terminateProcessByPid(extBroker.pid); } catch {}
    }
    if (spawnedBrokerPid) {
      try { await terminateProcessByPid(spawnedBrokerPid); } catch {}
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
