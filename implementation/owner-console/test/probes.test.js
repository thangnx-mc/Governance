const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { provisionRoleCredential, readAndDecryptRoleFile } = require('../../extension-host/src/dpapi');
const { createBridgeProbes, cleanupProbeChild, spawnWithWin32Anchor } = require('../src/bridge-probes');
const { createAutostartCoordinator } = require('../src/autostart-coordinator');
const { createOwnerConsoleServer } = require('../src/server');
const { LIFECYCLE_STATES } = require('../src/broker-supervisor');
const { inspectEdgeNativeMessaging, inspectWindowsProcess, terminateProcessByPid, EDGE_NM_VALID_STATUS } = require('../src/windows-inspect');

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

test('GOV-P2-4.3: MCP & Extension probe failure modes, timeout/early-exit cleanup, credential/registry checks, and Broker gate', async () => {
  const tmpRoot = makeTempDir('gov-p2-4-3-neg-');
  const emptyCredDir = path.join(tmpRoot, 'empty-creds');
  fs.mkdirSync(emptyCredDir, { recursive: true });
  const healthyBroker = { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } };

  try {
    // 1. Broker unavailable/unhealthy halts both probes fail-closed
    const probesNoBroker = createBridgeProbes({
      credentialDir: emptyCredDir,
      inspectEdgeNativeMessagingFn: async () => ({ status: 'VERIFIED_OK', registryStatus: 'REGISTERED' }),
    });
    const mcpNoBroker = await probesNoBroker.probeMcpBridge({ brokerStatus: { state: LIFECYCLE_STATES.STOPPED, health: null } });
    assert.equal(mcpNoBroker.ok, false);
    assert.equal(mcpNoBroker.state, 'DEGRADED');
    assert.equal(mcpNoBroker.code, 'BROKER_UNAVAILABLE');

    const extNoBroker = await probesNoBroker.probeExtensionBridge({ brokerStatus: { state: LIFECYCLE_STATES.STOPPED, health: null } });
    assert.equal(extNoBroker.ok, false);
    assert.equal(extNoBroker.state, 'DEGRADED');
    assert.equal(extNoBroker.code, 'BROKER_UNAVAILABLE');

    // 2. Missing worker/pet DPAPI credentials fail closed
    const mcpMissingCred = await probesNoBroker.probeMcpBridge({ brokerStatus: healthyBroker });
    assert.equal(mcpMissingCred.ok, false);
    assert.equal(mcpMissingCred.state, 'ERROR');

    const extMissingCred = await probesNoBroker.probeExtensionBridge({ brokerStatus: healthyBroker });
    assert.equal(extMissingCred.ok, false);
    assert.equal(extMissingCred.state, 'ERROR');

    // 3. Invalid Edge registry/manifest/Extension ID & unreadable registry
    for (const [nmRes, expState, expCode] of [
      [{ status: 'UNKNOWN', registryStatus: 'UNKNOWN', detail: 'Registry unreadable' }, 'UNKNOWN', 'EDGE_REGISTRY_UNREADABLE'],
      [{ status: 'NOT_REGISTERED', registryStatus: 'NOT_REGISTERED', detail: 'Not registered' }, 'DEGRADED', 'NOT_REGISTERED'],
      [{ status: 'EXTENSION_ID_MISMATCH', registryStatus: 'REGISTERED', detail: 'Wrong extension ID' }, 'DEGRADED', 'EXTENSION_ID_MISMATCH'],
      [{ status: 'MANIFEST_INVALID', registryStatus: 'REGISTERED', detail: 'Bad JSON manifest' }, 'DEGRADED', 'MANIFEST_INVALID'],
    ]) {
      const pNm = createBridgeProbes({
        credentialDir: emptyCredDir,
        inspectEdgeNativeMessagingFn: async () => nmRes,
      });
      const rNm = await pNm.probeExtensionBridge({ brokerStatus: healthyBroker });
      assert.equal(rNm.ok, false);
      assert.equal(rNm.state, expState);
      assert.equal(rNm.code, expCode);
    }

    // 4. Malformed JSON-RPC, timeout, early exit, non-zero exit & child cleanup for MCP probe
    const malformedMcpScript = path.join(tmpRoot, 'bad-mcp.js');
    fs.writeFileSync(malformedMcpScript, 'process.stdout.write("not-json-rpc\\n");\n', 'utf8');
    const pBadMcp = createBridgeProbes({
      mcpEntryScript: malformedMcpScript,
      loadWorkerTokenFn: async () => ({ ok: true, token: 'wrk_dummy_test_token' }),
    });
    const rBadMcp = await pBadMcp.probeMcpBridge({ brokerStatus: healthyBroker });
    assert.equal(rBadMcp.ok, false);
    assert.equal(rBadMcp.code, 'MCP_MALFORMED_RESPONSE');

    const hangMcpScript = path.join(tmpRoot, 'hang-mcp.js');
    const hangPidFile = path.join(tmpRoot, 'hang-mcp.pid');
    fs.writeFileSync(hangMcpScript, `require('fs').writeFileSync(${JSON.stringify(hangPidFile)}, String(process.pid)); setInterval(() => {}, 1000);\n`, 'utf8');
    const pHangMcp = createBridgeProbes({
      mcpEntryScript: hangMcpScript,
      probeTimeoutMs: 250,
      loadWorkerTokenFn: async () => ({ ok: true, token: 'wrk_dummy_test_token' }),
    });
    const rHangMcp = await pHangMcp.probeMcpBridge({ brokerStatus: healthyBroker });
    assert.equal(rHangMcp.ok, false);
    assert.equal(rHangMcp.code, 'MCP_PROBE_TIMEOUT');
    const hangMcpPid = Number(fs.readFileSync(hangPidFile, 'utf8').trim());
    assert.equal((await inspectWindowsProcess(hangMcpPid)).status, 'NOT_FOUND');

    const earlyMcpScript = path.join(tmpRoot, 'early-mcp.js');
    fs.writeFileSync(earlyMcpScript, 'process.stderr.write("fatal err"); process.exit(2);\n', 'utf8');
    const pEarlyMcp = createBridgeProbes({
      mcpEntryScript: earlyMcpScript,
      loadWorkerTokenFn: async () => ({ ok: true, token: 'wrk_dummy_test_token' }),
    });
    const rEarlyMcp = await pEarlyMcp.probeMcpBridge({ brokerStatus: healthyBroker });
    assert.equal(rEarlyMcp.ok, false);
    assert.equal(rEarlyMcp.code, 'MCP_EARLY_EXIT');

    // 5. Malformed frame, timeout, early exit & cleanup for Host probe
    const malformedHostScript = path.join(tmpRoot, 'bad-host.js');
    fs.writeFileSync(malformedHostScript, 'process.stdout.write(Buffer.from([5,0,0,0,123,123,123,123,123]));\n', 'utf8');
    const pBadHost = createBridgeProbes({
      hostEntryScript: malformedHostScript,
      inspectEdgeNativeMessagingFn: async () => ({ status: 'VERIFIED_OK', registryStatus: 'REGISTERED' }),
      loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy_test_token' }),
    });
    const rBadHost = await pBadHost.probeExtensionBridge({ brokerStatus: healthyBroker });
    assert.equal(rBadHost.ok, false);

    const hangHostScript = path.join(tmpRoot, 'hang-host.js');
    const hangHostPidFile = path.join(tmpRoot, 'hang-host.pid');
    fs.writeFileSync(hangHostScript, `require('fs').writeFileSync(${JSON.stringify(hangHostPidFile)}, String(process.pid)); setInterval(() => {}, 1000);\n`, 'utf8');
    const pHangHost = createBridgeProbes({
      hostEntryScript: hangHostScript,
      probeTimeoutMs: 250,
      inspectEdgeNativeMessagingFn: async () => ({ status: 'VERIFIED_OK', registryStatus: 'REGISTERED' }),
      loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy_test_token' }),
    });
    const rHangHost = await pHangHost.probeExtensionBridge({ brokerStatus: healthyBroker });
    assert.equal(rHangHost.ok, false);
    assert.equal(rHangHost.code, 'HOST_PROBE_TIMEOUT');
    const hangHostPid = Number(fs.readFileSync(hangHostPidFile, 'utf8').trim());
    assert.equal((await inspectWindowsProcess(hangHostPid)).status, 'NOT_FOUND');

    const earlyHostScript = path.join(tmpRoot, 'early-host.js');
    fs.writeFileSync(earlyHostScript, 'process.exit(3);\n', 'utf8');
    const pEarlyHost = createBridgeProbes({
      hostEntryScript: earlyHostScript,
      inspectEdgeNativeMessagingFn: async () => ({ status: 'VERIFIED_OK', registryStatus: 'REGISTERED' }),
      loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy_test_token' }),
    });
    const rEarlyHost = await pEarlyHost.probeExtensionBridge({ brokerStatus: healthyBroker });
    assert.equal(rEarlyHost.ok, false);
    assert.equal(rEarlyHost.code, 'HOST_EARLY_EXIT');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GOV-P2-4.3: Coordinator pause/resume flags, concurrent probe deduplication, API security, and secret redaction', async () => {
  let mcpCalls = 0;
  let extCalls = 0;
  const mockSupervisor = {
    LIFECYCLE_STATES,
    async getStatus() {
      return {
        state: LIFECYCLE_STATES.RUNNING_SUPERVISED,
        ownership: 'SUPERVISED',
        pid: 5555,
        port: 5761,
        credentialsOk: true,
        health: { ok: true, paused: false, count: 0 },
      };
    },
    async startBrokerProcess() { return { ok: true, statusCode: 200 }; },
    async stopBrokerProcess() { return { ok: true, statusCode: 200 }; },
    async restartBrokerProcess() { return { ok: true, statusCode: 200 }; },
  };
  const mockProbes = {
    async probeMcpBridge() {
      mcpCalls += 1;
      await new Promise((r) => setTimeout(r, 40));
      return { ok: true, state: 'READY', details: { toolCount: 7, brokerTaskStateOk: true } };
    },
    async probeExtensionBridge() {
      extCalls += 1;
      await new Promise((r) => setTimeout(r, 40));
      return { ok: true, state: 'READY', details: { op: 'health', brokerOk: true } };
    },
  };

  const port = await getFreePort();
  const srv = createOwnerConsoleServer({
    port,
    brokerPort: await getFreePort(),
    brokerSupervisor: mockSupervisor,
    bridgeProbes: mockProbes,
    autoStartOnLaunch: true,
    useLegacyNodePipeForTest: true,
  });
  const info = await srv.start();

  try {
    const auth = await authenticateWithPipe(port, info.bootstrapPipePath);
    await info.coordinator.waitForIdle();
    assert.equal(mcpCalls, 1);
    assert.equal(extCalls, 1);

    // Concurrent probe deduplication
    const [m1, m2, e1, e2] = await Promise.all([
      httpRequest(port, 'POST', '/api/mcp/probe', { cookie: auth.cookie, origin: `http://127.0.0.1:${port}`, 'x-governance-csrf': auth.csrfToken }, {}),
      httpRequest(port, 'POST', '/api/mcp/probe', { cookie: auth.cookie, origin: `http://127.0.0.1:${port}`, 'x-governance-csrf': auth.csrfToken }, {}),
      httpRequest(port, 'POST', '/api/extension/probe', { cookie: auth.cookie, origin: `http://127.0.0.1:${port}`, 'x-governance-csrf': auth.csrfToken }, {}),
      httpRequest(port, 'POST', '/api/extension/probe', { cookie: auth.cookie, origin: `http://127.0.0.1:${port}`, 'x-governance-csrf': auth.csrfToken }, {}),
    ]);
    assert.equal(m1.statusCode, 200);
    assert.equal(m2.statusCode, 200);
    assert.equal(e1.statusCode, 200);
    assert.equal(e2.statusCode, 200);
    assert.equal(mcpCalls, 2);
    assert.equal(extCalls, 2);

    // Pause MCP & Extension monitoring -> autostart skips them; UI reopen preserves pause flags
    assert.equal((await httpRequest(port, 'POST', '/api/mcp/stop', { cookie: auth.cookie, origin: `http://127.0.0.1:${port}`, 'x-governance-csrf': auth.csrfToken }, {})).statusCode, 400);
    assert.equal((await httpRequest(port, 'POST', '/api/mcp/stop', { cookie: auth.cookie, origin: `http://127.0.0.1:${port}`, 'x-governance-csrf': auth.csrfToken }, { confirm: true })).statusCode, 200);
    assert.equal((await httpRequest(port, 'POST', '/api/extension/stop', { cookie: auth.cookie, origin: `http://127.0.0.1:${port}`, 'x-governance-csrf': auth.csrfToken }, { confirm: true })).statusCode, 200);

    const auth2 = await authenticateWithPipe(port, info.bootstrapPipePath);
    await httpRequest(port, 'POST', '/api/lifecycle/autostart', { cookie: auth2.cookie, origin: `http://127.0.0.1:${port}`, 'x-governance-csrf': auth2.csrfToken }, {});
    assert.equal(mcpCalls, 2);
    assert.equal(extCalls, 2);

    const mcpStat = await httpRequest(port, 'GET', '/api/mcp/status', { cookie: auth2.cookie });
    assert.equal(mcpStat.json.monitoringPaused, true);
    assert.equal(mcpStat.json.externalClientConnected, null);
    const extStat = await httpRequest(port, 'GET', '/api/extension/status', { cookie: auth2.cookie });
    assert.equal(extStat.json.monitoringPaused, true);
    assert.equal(extStat.json.extensionConnected, null);

    // Explicit probe clears pause flag
    const resumeMcp = await httpRequest(port, 'POST', '/api/mcp/probe', { cookie: auth2.cookie, origin: `http://127.0.0.1:${port}`, 'x-governance-csrf': auth2.csrfToken }, {});
    assert.equal(resumeMcp.statusCode, 200);
    assert.equal(resumeMcp.json.manualStopFlags.mcp, false);
    assert.equal(mcpCalls, 3);

    // Auth / Origin / CSRF / Content-Type rejections
    assert.equal((await httpRequest(port, 'GET', '/api/mcp/status')).statusCode, 401);
    assert.equal((await httpRequest(port, 'GET', '/api/extension/status')).statusCode, 401);
    assert.equal((await httpRequest(port, 'POST', '/api/mcp/probe', { cookie: auth2.cookie, origin: 'https://evil.example', 'x-governance-csrf': auth2.csrfToken }, {})).statusCode, 403);
    assert.equal((await httpRequest(port, 'POST', '/api/extension/probe', { cookie: auth2.cookie, origin: `http://127.0.0.1:${port}`, 'x-governance-csrf': 'bad' }, {})).statusCode, 403);
  } finally {
    await info.close();
  }
});

test('GOV-P2-4.3-WIN: Real Windows DPAPI + real broker.js + real broker-mcp.js + real host.js end-to-end readiness probes', async () => {
  const tmpRoot = makeTempDir('gov-p2-4-3-win-');
  const stateDir = path.join(tmpRoot, 'state');
  const credDir = path.join(tmpRoot, 'Governance', 'credentials');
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
  const consolePort = await getFreePort();
  let spawnedBrokerPid = null;

  const srv = createOwnerConsoleServer({
    port: consolePort,
    brokerPort,
    stateDir,
    credentialDir: credDir,
    autoStartOnLaunch: true,
    inspectEdgeNativeMessagingFn: async () => ({ status: 'VERIFIED_OK', registryStatus: 'REGISTERED' }),
  });
  const info = await srv.start();

  try {
    const auth = await authenticateWithPipe(consolePort, info.bootstrapPipePath);
    await info.coordinator.waitForIdle();

    const comp = await httpRequest(consolePort, 'GET', '/api/lifecycle/components', { cookie: auth.cookie });
    assert.equal(comp.statusCode, 200);
    assert.equal(comp.json.components.broker.state, LIFECYCLE_STATES.RUNNING_SUPERVISED);
    spawnedBrokerPid = comp.json.components.broker.pid;

    // Real broker-mcp.js + worker DPAPI probe reached READY!
    assert.equal(comp.json.components.mcp.state, 'READY', JSON.stringify(comp.json.components.mcp));
    assert.equal(comp.json.components.mcp.healthVerified, true);
    assert.equal(comp.json.components.mcp.ownership, 'EXTERNAL_CLIENT_MANAGED');
    assert.equal(comp.json.components.mcp.externalClientConnected, null);
    assert.equal(comp.json.components.mcp.details.brokerTaskStateOk, true);

    // Real host.js + pet DPAPI probe reached READY!
    assert.equal(comp.json.components.extension.state, 'READY', JSON.stringify(comp.json.components.extension));
    assert.equal(comp.json.components.extension.healthVerified, true);
    assert.equal(comp.json.components.extension.ownership, 'BROWSER_MANAGED');
    assert.equal(comp.json.components.extension.extensionConnected, null);
    assert.equal(comp.json.components.extension.details.brokerOk, true);

    // Secret-redaction check: none of the real role tokens appear in any API response!
    const rawComp = comp.raw;
    assert.equal(rawComp.includes(ownerToken), false);
    assert.equal(rawComp.includes(workerToken), false);
    assert.equal(rawComp.includes(petToken), false);

    // Stop Broker cleanly
    const stopRes = await httpRequest(
      consolePort,
      'POST',
      '/api/broker/stop',
      { cookie: auth.cookie, origin: `http://127.0.0.1:${consolePort}`, 'x-governance-csrf': auth.csrfToken },
      { confirm: true }
    );
    assert.equal(stopRes.statusCode, 200);
    assert.equal((await inspectWindowsProcess(spawnedBrokerPid)).status, 'NOT_FOUND');
    spawnedBrokerPid = null;
  } finally {
    await info.close();
    if (spawnedBrokerPid) {
      try { await terminateProcessByPid(spawnedBrokerPid); } catch {}
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GOV-P2-4.3-C1-R1: Handle-bound verification, PID-reuse TOCTOU prevention, and fail-closed cleanup guarantees', async () => {
  const EventEmitter = require('node:events');
  const scriptPath = path.resolve(__dirname, '..', '..', 'broker', 'src', 'broker-mcp.js');
  const hostScriptPath = path.resolve(__dirname, '..', '..', 'extension-host', 'src', 'host.js');
  const nowIso = new Date().toISOString();
  const baseIdentity = {
    pid: 55123,
    expectedExecutablePath: process.execPath,
    expectedScriptPath: scriptPath,
    expectedOwnerSid: 'S-1-5-21-1000-2000-3000-1001',
    spawnedAtMs: Date.now(),
    initialCreationDate: nowIso,
  };
  const validProc = {
    status: 'FOUND',
    exists: true,
    pid: 55123,
    executablePath: process.execPath,
    commandLine: `"${process.execPath}" "${scriptPath}"`,
    ownerSid: 'S-1-5-21-1000-2000-3000-1001',
    creationDate: nowIso,
  };

  function makeFakeChild(exitCode = null) {
    const child = new EventEmitter();
    child.pid = 55123;
    child.exitCode = exitCode;
    child.signalCode = null;
    child.stdout = null;
    child.stderr = null;
    return child;
  }

  // 1. Exact process instance verified and terminated through the same retained handle (and handle closed)
  let termCalls1 = 0;
  let closed1 = false;
  const res1 = await cleanupProbeChild(makeFakeChild(null), baseIdentity, {
    openProcessHandleFn: async (pid) => {
      assert.equal(pid, 55123);
      return {
        status: 'OPENED',
        async queryIdentity() { return validProc; },
        async terminateAndWait() {
          termCalls1 += 1;
          return { ok: true, status: 'TERMINATED_VERIFIED' };
        },
        async close() { closed1 = true; },
      };
    },
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.status, 'TERMINATED_VERIFIED');
  assert.equal(termCalls1, 1);
  assert.equal(closed1, true);

  // 2. PID reused between initial PID inspection and handle open/query -> replacement NEVER terminated
  let termCallsToctou = 0;
  let closedToctou = false;
  const resToctou = await cleanupProbeChild(makeFakeChild(null), baseIdentity, {
    openProcessHandleFn: async () => ({
      status: 'OPENED',
      async queryIdentity() {
        return {
          ...validProc,
          executablePath: 'C:\\Windows\\System32\\cmd.exe',
          commandLine: 'cmd.exe /c echo replacement',
          creationDate: new Date(Date.now() + 20000).toISOString(),
        };
      },
      async terminateAndWait() {
        termCallsToctou += 1;
        return { ok: true };
      },
      async close() { closedToctou = true; },
    }),
  });
  assert.equal(resToctou.ok, false);
  assert.equal(resToctou.code, 'PROCESS_IDENTITY_MISMATCH');
  assert.equal(termCallsToctou, 0);
  assert.equal(closedToctou, true);

  // 3-6. Executable mismatch, command/script mismatch, owner SID mismatch, creation-time mismatch -> NO termination
  for (const mutated of [
    { executablePath: 'C:\\Windows\\System32\\notepad.exe' },
    { commandLine: `"${process.execPath}" "C:\\other\\evil.js"` },
    { ownerSid: 'S-1-5-21-9999-9999-9999-1001' },
    { creationDate: new Date(Date.now() - 60000).toISOString() },
  ]) {
    let termCalls = 0;
    let closed = false;
    const r = await cleanupProbeChild(makeFakeChild(null), baseIdentity, {
      openProcessHandleFn: async () => ({
        status: 'OPENED',
        async queryIdentity() { return { ...validProc, ...mutated }; },
        async terminateAndWait() { termCalls += 1; return { ok: true }; },
        async close() { closed = true; },
      }),
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'PROCESS_IDENTITY_MISMATCH');
    assert.equal(termCalls, 0);
    assert.equal(closed, true);
  }

  // 7. Handle open failure & handle query failure -> fail closed, no PID-only termination
  const rOpenFail = await cleanupProbeChild(makeFakeChild(null), baseIdentity, {
    openProcessHandleFn: async () => ({ status: 'HANDLE_OPEN_FAILED', error: 'Access denied' }),
  });
  assert.equal(rOpenFail.ok, false);
  assert.equal(rOpenFail.code, 'PROCESS_HANDLE_OPEN_FAILED');

  let termOnQueryFail = 0;
  let closedOnQueryFail = false;
  const rQueryFail = await cleanupProbeChild(makeFakeChild(null), baseIdentity, {
    openProcessHandleFn: async () => ({
      status: 'OPENED',
      async queryIdentity() { return { status: 'INSPECTION_FAILED', error: 'NtQueryInformationProcess failed' }; },
      async terminateAndWait() { termOnQueryFail += 1; return { ok: true }; },
      async close() { closedOnQueryFail = true; },
    }),
  });
  assert.equal(rQueryFail.ok, false);
  assert.equal(rQueryFail.code, 'PROCESS_INSPECTION_FAILED');
  assert.equal(termOnQueryFail, 0);
  assert.equal(closedOnQueryFail, true);

  // 8. Termination succeeds but handle does not signal exit before deadline -> PROBE_CLEANUP_TIMEOUT
  let termCallsTimeout = 0;
  let closedTimeout = false;
  const resTimeout = await cleanupProbeChild(makeFakeChild(null), baseIdentity, {
    cleanupTimeoutMs: 150,
    openProcessHandleFn: async () => ({
      status: 'OPENED',
      async queryIdentity() { return validProc; },
      async terminateAndWait() {
        termCallsTimeout += 1;
        return { ok: false, status: 'CLEANUP_TIMEOUT', code: 'PROBE_CLEANUP_TIMEOUT', error: 'WaitForSingleObject timed out' };
      },
      async close() { closedTimeout = true; },
    }),
  });
  assert.equal(resTimeout.ok, false);
  assert.equal(resTimeout.code, 'PROBE_CLEANUP_TIMEOUT');
  assert.equal(termCallsTimeout, 1);
  assert.equal(closedTimeout, true);

  // 9. Natural child exit before cleanup -> NO handle open or termination
  let openCallsNatural = 0;
  const resNatural = await cleanupProbeChild(makeFakeChild(0), baseIdentity, {
    openProcessHandleFn: async () => {
      openCallsNatural += 1;
      throw new Error('Must not open handle if child already exited');
    },
  });
  assert.equal(resNatural.ok, true);
  assert.equal(resNatural.status, 'EXITED_NATURALLY');
  assert.equal(openCallsNatural, 0);

  // 10. Both MCP and Host probes use the same handle-bound cleanup contract
  const tmpRoot = makeTempDir('gov-p2-4-3-c1-r1-');
  try {
    const hangScript = path.join(tmpRoot, 'hang.js');
    fs.writeFileSync(hangScript, 'setInterval(() => {}, 1000);\n', 'utf8');
    let mcpTermCalls = 0;
    let hostTermCalls = 0;
    let realMcpPid = null;
    let realHostPid = null;

    const mcpProbes = createBridgeProbes({
      mcpEntryScript: hangScript,
      probeTimeoutMs: 150,
      loadWorkerTokenFn: async () => ({ ok: true, token: 'wrk_dummy' }),
      getCurrentUserSidFn: async () => 'S-1-5-21-1000-2000-3000-1001',
      spawnFn: (exe, args, opts) => {
        const ch = spawn(exe, args, opts);
        realMcpPid = ch.pid;
        return ch;
      },
      openProcessHandleFn: async (pid) => ({
        status: 'OPENED',
        async queryIdentity() {
          return {
            status: 'FOUND',
            exists: true,
            pid,
            executablePath: 'C:\\other\\unrelated.exe',
            commandLine: 'unrelated.exe',
            ownerSid: 'S-1-5-21-1000-2000-3000-1001',
            creationDate: new Date().toISOString(),
          };
        },
        async terminateAndWait() { mcpTermCalls += 1; return { ok: true }; },
        async close() {},
      }),
    });
    const mcpOut = await mcpProbes.probeMcpBridge({
      brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } },
    });
    assert.equal(mcpOut.ok, false);
    assert.equal(mcpOut.code, 'MCP_PROBE_TIMEOUT');
    assert.equal(mcpOut.cleanup.code, 'PROCESS_IDENTITY_MISMATCH');
    assert.equal(mcpTermCalls, 0);
    if (realMcpPid) {
      await terminateProcessByPid(realMcpPid);
      assert.equal((await inspectWindowsProcess(realMcpPid)).status, 'NOT_FOUND');
    }

    const hostProbes = createBridgeProbes({
      hostEntryScript: hangScript,
      probeTimeoutMs: 150,
      inspectEdgeNativeMessagingFn: async () => ({ status: 'VERIFIED_OK', registryStatus: 'REGISTERED' }),
      loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy' }),
      getCurrentUserSidFn: async () => 'S-1-5-21-1000-2000-3000-1001',
      spawnFn: (exe, args, opts) => {
        const ch = spawn(exe, args, opts);
        realHostPid = ch.pid;
        return ch;
      },
      openProcessHandleFn: async (pid) => ({
        status: 'OPENED',
        async queryIdentity() {
          return {
            status: 'FOUND',
            exists: true,
            pid,
            executablePath: process.execPath,
            commandLine: `"${process.execPath}" "${hostScriptPath}"`,
            ownerSid: 'S-1-5-21-1000-2000-3000-1001',
            creationDate: new Date().toISOString(),
          };
        },
        async terminateAndWait() { hostTermCalls += 1; return { ok: true }; },
        async close() {},
      }),
    });
    const hostOut = await hostProbes.probeExtensionBridge({
      brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } },
    });
    assert.equal(hostOut.ok, false);
    assert.equal(hostOut.code, 'HOST_PROBE_TIMEOUT');
    assert.equal(hostOut.cleanup.code, 'PROCESS_IDENTITY_MISMATCH');
    assert.equal(hostTermCalls, 0);
    if (realHostPid) {
      await terminateProcessByPid(realHostPid);
      assert.equal((await inspectWindowsProcess(realHostPid)).status, 'NOT_FOUND');
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GOV-P2-4.3-C1-R2: Mandatory original process creationDate anchor prevents same-script PID-reuse termination', async () => {
  const EventEmitter = require('node:events');
  const scriptPath = path.resolve(__dirname, '..', '..', 'broker', 'src', 'broker-mcp.js');
  const nowMs = Date.now();
  const anchorIso = new Date(nowMs).toISOString();
  const validProc = {
    status: 'FOUND',
    exists: true,
    pid: 61234,
    executablePath: process.execPath,
    commandLine: `"${process.execPath}" "${scriptPath}"`,
    ownerSid: 'S-1-5-21-1000-2000-3000-1001',
    creationDate: anchorIso,
  };

  function makeFakeChild() {
    const child = new EventEmitter();
    child.pid = 61234;
    child.exitCode = null;
    child.signalCode = null;
    child.stdout = null;
    child.stderr = null;
    return child;
  }

  // 1, 2 & 3. Missing or invalid initialCreationDate refuses termination even if exe, script, SID, and ±10s window match
  for (const badAnchor of [null, '', 'not-a-valid-date']) {
    let termCalls = 0;
    let closed = false;
    const replacementWithinWindow = {
      ...validProc,
      creationDate: new Date(nowMs + 500).toISOString(),
    };
    const res = await cleanupProbeChild(
      makeFakeChild(),
      {
        pid: 61234,
        expectedExecutablePath: process.execPath,
        expectedScriptPath: scriptPath,
        expectedOwnerSid: 'S-1-5-21-1000-2000-3000-1001',
        spawnedAtMs: nowMs,
        initialCreationDate: badAnchor,
      },
      {
        openProcessHandleFn: async () => ({
          status: 'OPENED',
          async queryIdentity() { return replacementWithinWindow; },
          async terminateAndWait() { termCalls += 1; return { ok: true }; },
          async close() { closed = true; },
        }),
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.code, 'PROCESS_IDENTITY_UNVERIFIED');
    assert.equal(termCalls, 0);
    assert.equal(closed, true);
  }

  // 4 & 5. Exact original anchor permits handle-bound termination and closes handle
  let okTermCalls = 0;
  let okClosed = false;
  const okRes = await cleanupProbeChild(
    makeFakeChild(),
    {
      pid: 61234,
      expectedExecutablePath: process.execPath,
      expectedScriptPath: scriptPath,
      expectedOwnerSid: 'S-1-5-21-1000-2000-3000-1001',
      spawnedAtMs: nowMs,
      initialCreationDate: anchorIso,
    },
    {
      openProcessHandleFn: async () => ({
        status: 'OPENED',
        async queryIdentity() { return validProc; },
        async terminateAndWait() { okTermCalls += 1; return { ok: true, status: 'TERMINATED_VERIFIED' }; },
        async close() { okClosed = true; },
      }),
    }
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 'TERMINATED_VERIFIED');
  assert.equal(okTermCalls, 1);
  assert.equal(okClosed, true);

  // 5b. Production defaultHandleVerifyAndTerminateWindows refuses missing initialCreationDate on a real live process
  const tmpRoot = makeTempDir('gov-p2-4-3-c1-r2-');
  let liveProc = null;
  try {
    const hangScript = path.join(tmpRoot, 'hang.js');
    fs.writeFileSync(hangScript, 'setInterval(() => {}, 1000);\n', 'utf8');
    liveProc = spawn(process.execPath, [hangScript], { stdio: 'ignore', windowsHide: true });
    const winRes = await cleanupProbeChild(liveProc, {
      pid: liveProc.pid,
      expectedExecutablePath: process.execPath,
      expectedScriptPath: hangScript,
      expectedOwnerSid: null,
      spawnedAtMs: Date.now(),
      initialCreationDate: null,
    });
    assert.equal(winRes.ok, false);
    assert.equal(winRes.code, 'PROCESS_IDENTITY_UNVERIFIED');
    assert.equal((await inspectWindowsProcess(liveProc.pid)).status, 'FOUND');
    await terminateProcessByPid(liveProc.pid);
    assert.equal((await inspectWindowsProcess(liveProc.pid)).status, 'NOT_FOUND');
    liveProc = null;

    // 6. Both MCP and Extension Host probes fail closed with PROCESS_IDENTITY_UNVERIFIED when initial anchor fails
    let mcpPid = null;
    let hostPid = null;
    const mcpProbes = createBridgeProbes({
      mcpEntryScript: hangScript,
      probeTimeoutMs: 150,
      loadWorkerTokenFn: async () => ({ ok: true, token: 'wrk_dummy' }),
      inspectProcessFn: async () => ({ status: 'INSPECTION_FAILED', exists: false }),
      spawnFn: (exe, args, opts) => {
        const ch = spawn(exe, args, opts);
        mcpPid = ch.pid;
        return ch;
      },
    });
    const mcpOut = await mcpProbes.probeMcpBridge({
      brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } },
    });
    assert.equal(mcpOut.ok, false);
    assert.equal(mcpOut.cleanup.code, 'PROCESS_IDENTITY_UNVERIFIED');
    if (mcpPid) {
      assert.equal((await inspectWindowsProcess(mcpPid)).status, 'FOUND');
      await terminateProcessByPid(mcpPid);
      assert.equal((await inspectWindowsProcess(mcpPid)).status, 'NOT_FOUND');
    }

    const hostProbes = createBridgeProbes({
      hostEntryScript: hangScript,
      probeTimeoutMs: 150,
      inspectEdgeNativeMessagingFn: async () => ({ status: 'VERIFIED_OK', registryStatus: 'REGISTERED' }),
      loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy' }),
      inspectProcessFn: async () => ({ status: 'INSPECTION_FAILED', exists: false }),
      spawnFn: (exe, args, opts) => {
        const ch = spawn(exe, args, opts);
        hostPid = ch.pid;
        return ch;
      },
    });
    const hostOut = await hostProbes.probeExtensionBridge({
      brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } },
    });
    assert.equal(hostOut.ok, false);
    assert.equal(hostOut.cleanup.code, 'PROCESS_IDENTITY_UNVERIFIED');
    if (hostPid) {
      assert.equal((await inspectWindowsProcess(hostPid)).status, 'FOUND');
      await terminateProcessByPid(hostPid);
      assert.equal((await inspectWindowsProcess(hostPid)).status, 'NOT_FOUND');
    }
  } finally {
    if (liveProc && liveProc.pid) {
      try { await terminateProcessByPid(liveProc.pid); } catch {}
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GOV-P2-4.3-C1-R3: Spawn-bound Win32 CreateProcessW anchor prevents PID-reuse-before-capture across MCP and Host', async () => {
  const tmpRoot = makeTempDir('gov-p2-4-3-c1-r3-');
  let replacementProc = null;
  try {
    const hangScript = path.join(tmpRoot, 'hang.js');
    fs.writeFileSync(hangScript, 'setInterval(() => {}, 1000);\n', 'utf8');

    // Start a real replacement process with identical exe, script, owner SID, and creation time within the spawn window.
    replacementProc = spawn(process.execPath, [hangScript], {
      cwd: tmpRoot,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    assert.ok(Number.isInteger(replacementProc.pid) && replacementProc.pid > 0);
    const replacementInspect = await inspectWindowsProcess(replacementProc.pid);
    assert.equal(replacementInspect.status, 'FOUND');

    // Helper fake child whose PID collides with replacementProc.pid and has no spawn-bound anchor,
    // even if a post-spawn PID lookup (inspectProcessFn) returns FOUND for replacementProc.
    const makeCollidingChild = () => {
      const { EventEmitter } = require('node:events');
      const fake = new EventEmitter();
      fake.pid = replacementProc.pid;
      fake.exitCode = null;
      fake.signalCode = null;
      fake.stdin = { write() {}, end() {} };
      fake.stdout = new EventEmitter();
      fake.stderr = new EventEmitter();
      return fake;
    };

    // 1 & 2 & 3. PID reused before initial identity capture: same exe, script, SID, within +/-10s window ->
    // replacement must NEVER be adopted via PID inspection or terminated (MCP + Extension Host).
    for (const kind of ['mcp', 'host']) {
      let postSpawnLookupCalled = 0;
      const probes = createBridgeProbes({
        mcpEntryScript: hangScript,
        hostEntryScript: hangScript,
        probeTimeoutMs: 100,
        loadWorkerTokenFn: async () => ({ ok: true, token: 'wrk_dummy' }),
        loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy' }),
        inspectEdgeNativeMessagingFn: async () => ({ status: 'VERIFIED_OK', registryStatus: 'REGISTERED' }),
        inspectProcessFn: async () => {
          postSpawnLookupCalled += 1;
          return replacementInspect;
        },
        spawnFn: () => makeCollidingChild(),
      });
      const out = kind === 'mcp'
        ? await probes.probeMcpBridge({ brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } } })
        : await probes.probeExtensionBridge({ brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } } });
      assert.equal(out.ok, false);
      assert.ok(out.cleanup, `${kind} should include cleanup result`);
      assert.equal(out.cleanup.ok, false);
      assert.equal(out.cleanup.code, 'PROCESS_IDENTITY_UNVERIFIED');
      assert.equal(postSpawnLookupCalled, 0, 'Must never call post-spawn PID inspection to anchor original identity');
      assert.equal((await inspectWindowsProcess(replacementProc.pid)).status, 'FOUND', 'Replacement process must remain untouched');
    }

    // 4. Missing or failed spawn-bound identity capture fails closed (MCP + Extension Host).
    for (const kind of ['mcp', 'host']) {
      const probesFailAnchor = createBridgeProbes({
        mcpEntryScript: hangScript,
        hostEntryScript: hangScript,
        probeTimeoutMs: 100,
        loadWorkerTokenFn: async () => ({ ok: true, token: 'wrk_dummy' }),
        loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy' }),
        inspectEdgeNativeMessagingFn: async () => ({ status: 'VERIFIED_OK', registryStatus: 'REGISTERED' }),
        spawnAnchoredProbeFn: async () => ({
          ok: false,
          code: 'SPAWN_ANCHOR_FAILED',
          error: 'Simulated CreateProcessW anchor failure',
        }),
      });
      const out = kind === 'mcp'
        ? await probesFailAnchor.probeMcpBridge({ brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } } })
        : await probesFailAnchor.probeExtensionBridge({ brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } } });
      assert.equal(out.ok, false);
      assert.equal(out.code, 'SPAWN_ANCHOR_FAILED');
      assert.equal(out.cleanup.ok, false);
      assert.equal(out.cleanup.code, 'PROCESS_IDENTITY_UNVERIFIED');
    }

    // 5 & 6. Genuine Windows spawnWithWin32Anchor captures CreateProcessW hProcess creation timestamp
    // and permits handle-bound cleanup on timeout for BOTH MCP and Extension Host.
    for (const kind of ['mcp', 'host']) {
      let observedAnchor = null;
      const probesRealAnchor = createBridgeProbes({
        mcpEntryScript: hangScript,
        hostEntryScript: hangScript,
        probeTimeoutMs: 150,
        cleanupTimeoutMs: 3000,
        loadWorkerTokenFn: async () => ({ ok: true, token: 'wrk_dummy' }),
        loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy' }),
        inspectEdgeNativeMessagingFn: async () => ({ status: 'VERIFIED_OK', registryStatus: 'REGISTERED' }),
        spawnAnchoredProbeFn: async (exe, args, opts) => {
          const res = await spawnWithWin32Anchor(exe, args, opts);
          observedAnchor = res;
          return res;
        },
      });
      const out = kind === 'mcp'
        ? await probesRealAnchor.probeMcpBridge({ brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } } })
        : await probesRealAnchor.probeExtensionBridge({ brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } } });
      assert.equal(out.ok, false);
      assert.equal(out.code, kind === 'mcp' ? 'MCP_PROBE_TIMEOUT' : 'HOST_PROBE_TIMEOUT');
      assert.ok(observedAnchor && observedAnchor.ok === true, `${kind} spawnWithWin32Anchor should succeed`);
      assert.ok(Number.isInteger(observedAnchor.pid) && observedAnchor.pid > 0);
      assert.ok(typeof observedAnchor.initialCreationDate === 'string' && !Number.isNaN(Date.parse(observedAnchor.initialCreationDate)));
      assert.equal((await inspectWindowsProcess(observedAnchor.pid)).status, 'NOT_FOUND', `${kind} child must be terminated and verified NOT_FOUND`);
    }
  } finally {
    if (replacementProc && replacementProc.pid) {
      try { await terminateProcessByPid(replacementProc.pid); } catch {}
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GOV-P2-4.3-C1-R4: Fail-safe Win32 spawn helper ownership, authenticated anchor pipe, and failure cleanup', async () => {
  const tmpRoot = makeTempDir('gov-p2-4-3-c1-r4-');
  const activeToCleanup = [];
  try {
    const hangScript = path.join(tmpRoot, 'hang.js');
    fs.writeFileSync(hangScript, 'setInterval(() => {}, 1000);\n', 'utf8');

    // 1. Helper fails before CreateProcessW: no target exists.
    const failBeforeCp = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      cleanupTimeoutMs: 3000,
      _testFaultStage: 'FAIL_BEFORE_CREATE_PROCESS',
    });
    assert.equal(failBeforeCp.ok, false);
    assert.equal(failBeforeCp.cleanup.ok, true);
    assert.equal(failBeforeCp.cleanup.status, 'NO_TARGET');
    assert.equal(failBeforeCp.cleanup.targetPid, null);

    // 2. Helper fails after CreateProcessW but before anchor delivery: target terminated & confirmed exited.
    const failAfterCp = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      cleanupTimeoutMs: 4000,
      _testFaultStage: 'FAIL_AFTER_CREATE_PROCESS_BEFORE_CONNECT',
    });
    assert.equal(failAfterCp.ok, false);
    assert.equal(failAfterCp.cleanup.ok, true);
    assert.equal(failAfterCp.cleanup.status, 'TARGET_TERMINATED');
    assert.ok(Number.isInteger(failAfterCp.cleanup.targetPid) && failAfterCp.cleanup.targetPid > 0);
    assert.equal((await inspectWindowsProcess(failAfterCp.cleanup.targetPid)).status, 'NOT_FOUND');

    // 3. Anchor delivery fails after target creation: no suspended target remains.
    const failBeforeAnchor = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      cleanupTimeoutMs: 4000,
      _testFaultStage: 'FAIL_AFTER_CONNECT_BEFORE_ANCHOR',
    });
    assert.equal(failBeforeAnchor.ok, false);
    assert.equal(failBeforeAnchor.cleanup.ok, true);
    assert.equal(failBeforeAnchor.cleanup.status, 'TARGET_TERMINATED');
    assert.ok(Number.isInteger(failBeforeAnchor.cleanup.targetPid) && failBeforeAnchor.cleanup.targetPid > 0);
    assert.equal((await inspectWindowsProcess(failBeforeAnchor.cleanup.targetPid)).status, 'NOT_FOUND');

    // 4. ResumeThread fails: target is terminated and confirmed exited.
    const failResume = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      cleanupTimeoutMs: 4000,
      _testFaultStage: 'FAIL_RESUME_THREAD',
    });
    assert.equal(failResume.ok, false);
    assert.equal(failResume.code, 'SPAWN_RESUME_FAILED');
    assert.equal(failResume.cleanup.ok, true);
    assert.equal(failResume.cleanup.status, 'TARGET_TERMINATED');
    assert.ok(Number.isInteger(failResume.cleanup.targetPid) && failResume.cleanup.targetPid > 0);
    assert.equal((await inspectWindowsProcess(failResume.cleanup.targetPid)).status, 'NOT_FOUND');

    // 5. Anchor timeout occurs while helper owns a suspended target: cancellation waits for helper target cleanup.
    const timeoutWithSuspended = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 1800,
      cleanupTimeoutMs: 6000,
      _testFaultStage: 'DELAY_BEFORE_CONNECT_MS:2400',
    });
    assert.equal(timeoutWithSuspended.ok, false);
    assert.equal(timeoutWithSuspended.code, 'SPAWN_ANCHOR_TIMEOUT');
    assert.equal(timeoutWithSuspended.cleanup.ok, true);
    assert.equal(timeoutWithSuspended.cleanup.helperExited, true);
    assert.equal(timeoutWithSuspended.cleanup.status, 'TARGET_TERMINATED');
    assert.ok(Number.isInteger(timeoutWithSuspended.cleanup.targetPid) && timeoutWithSuspended.cleanup.targetPid > 0);
    assert.equal((await inspectWindowsProcess(timeoutWithSuspended.cleanup.targetPid)).status, 'NOT_FOUND');

    // 6. Malformed pipe client attempts to submit an anchor: rejected; legitimate helper still delivers its anchor.
    const malformedTestRes = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      _onPipeListening: ({ pipePath }) => {
        const rogue = net.connect(pipePath, () => {
          rogue.write('GARBAGE_NOT_AN_ANCHOR\n');
        });
        rogue.on('error', () => {});
      },
    });
    assert.equal(malformedTestRes.ok, true);
    assert.ok(malformedTestRes.rejectedAttempts.includes('UNAUTHENTICATED_CLIENT'));
    activeToCleanup.push(malformedTestRes.pid);
    await terminateProcessByPid(malformedTestRes.pid);
    assert.equal((await inspectWindowsProcess(malformedTestRes.pid)).status, 'NOT_FOUND');

    // 7 & 8. Unexpected client cannot impersonate helper / inject unrelated PID; duplicate/replayed anchor is rejected.
    const unrelatedProc = spawn(process.execPath, [hangScript], { cwd: tmpRoot, windowsHide: true, stdio: 'ignore' });
    activeToCleanup.push(unrelatedProc.pid);
    assert.equal((await inspectWindowsProcess(unrelatedProc.pid)).status, 'FOUND');

    let capturedPipePath = null;
    let capturedToken = null;
    const impersonateAndReplayRes = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      _onPipeListening: ({ pipePath, authToken }) => {
        capturedPipePath = pipePath;
        capturedToken = authToken;
        // Rogue impersonation with wrong token & unrelated PID
        const rogue = net.connect(pipePath, () => {
          rogue.write(`ANCHOR|${unrelatedProc.pid}|wrong-auth-token|${unrelatedProc.pid}|${new Date().toISOString()}\n`);
        });
        rogue.on('error', () => {});
      },
    });
    assert.equal(impersonateAndReplayRes.ok, true);
    assert.notEqual(impersonateAndReplayRes.pid, unrelatedProc.pid);
    assert.ok(impersonateAndReplayRes.rejectedAttempts.includes('UNAUTHENTICATED_CLIENT'));
    // Attempt replay against closed/accepted pipe
    const replayFailed = await new Promise((resolve) => {
      const replaySock = net.connect(capturedPipePath, () => {
        replaySock.write(`ANCHOR|${process.pid}|${capturedToken}|${unrelatedProc.pid}|${new Date().toISOString()}\n`);
      });
      replaySock.on('error', () => resolve(true));
      replaySock.on('close', () => resolve(true));
      setTimeout(() => resolve(true), 250);
    });
    assert.equal(replayFailed, true);
    assert.equal((await inspectWindowsProcess(unrelatedProc.pid)).status, 'FOUND', 'Unrelated process must remain alive');
    await terminateProcessByPid(impersonateAndReplayRes.pid);
    assert.equal((await inspectWindowsProcess(impersonateAndReplayRes.pid)).status, 'NOT_FOUND');
    await terminateProcessByPid(unrelatedProc.pid);
    assert.equal((await inspectWindowsProcess(unrelatedProc.pid)).status, 'NOT_FOUND');

    // 9. Helper exits unexpectedly without emitting ANCHOR_CLEANUP|...: explicit unverified failure.
    const unexpectedExit = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      _testFaultStage: 'UNEXPECTED_EXIT_WITHOUT_ACK',
    });
    assert.equal(unexpectedExit.ok, false);
    assert.equal(unexpectedExit.code, 'SPAWN_ANCHOR_CLEANUP_UNVERIFIED');
    assert.equal(unexpectedExit.cleanup.ok, false);
    assert.equal(unexpectedExit.cleanup.status, 'UNVERIFIED');
    assert.equal(unexpectedExit.cleanup.helperExited, true);

    // 10. Both MCP and Extension Host probe paths enforce the same safe spawn-helper contract.
    for (const kind of ['mcp', 'host']) {
      const probes = createBridgeProbes({
        mcpEntryScript: hangScript,
        hostEntryScript: hangScript,
        probeTimeoutMs: 5000,
        loadWorkerTokenFn: async () => ({ ok: true, token: 'wrk_dummy' }),
        loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy' }),
        inspectEdgeNativeMessagingFn: async () => ({ status: 'VERIFIED_OK', registryStatus: 'REGISTERED' }),
        spawnAnchoredProbeFn: (exe, args, opts) => spawnWithWin32Anchor(exe, args, {
          ...opts,
          _testFaultStage: 'FAIL_AFTER_CREATE_PROCESS_BEFORE_CONNECT',
        }),
      });
      const out = kind === 'mcp'
        ? await probes.probeMcpBridge({ brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } } })
        : await probes.probeExtensionBridge({ brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } } });
      assert.equal(out.ok, false);
      assert.equal(out.code, 'SPAWN_ANCHOR_FAILED');
      assert.equal(out.cleanup.ok, true);
      assert.equal(out.cleanup.status, 'TARGET_TERMINATED');
      assert.ok(Number.isInteger(out.cleanup.targetPid) && out.cleanup.targetPid > 0);
      assert.equal((await inspectWindowsProcess(out.cleanup.targetPid)).status, 'NOT_FOUND');
    }
  } finally {
    for (const pid of activeToCleanup) {
      if (Number.isInteger(pid) && pid > 0) {
        try { await terminateProcessByPid(pid); } catch {}
      }
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GOV-P2-4.3-C1-R5: Atomic two-phase resume handoff, exact control validation, and post-resume failure cleanup', async () => {
  const tmpRoot = makeTempDir('gov-p2-4-3-c1-r5-');
  const activeToCleanup = [];
  try {
    const hangScript = path.join(tmpRoot, 'hang.js');
    fs.writeFileSync(hangScript, 'setInterval(() => {}, 1000);\n', 'utf8');

    // 1. Normal successful two-phase handoff -> live target FOUND -> terminated -> NOT_FOUND.
    const normalRes = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      commitTimeoutMs: 2000,
      cleanupTimeoutMs: 4000,
    });
    assert.equal(normalRes.ok, true);
    assert.ok(Number.isInteger(normalRes.pid) && normalRes.pid > 0);
    activeToCleanup.push(normalRes.pid);
    assert.equal((await inspectWindowsProcess(normalRes.pid)).status, 'FOUND');
    await terminateProcessByPid(normalRes.pid);
    assert.equal((await inspectWindowsProcess(normalRes.pid)).status, 'NOT_FOUND');

    // 2. JS timeout after ResumeThread before RESUMED -> post-resume target terminated & confirmed NOT_FOUND.
    const postResumeTimeout = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 2000,
      commitTimeoutMs: 2000,
      cleanupTimeoutMs: 6000,
      _testFaultStage: 'DELAY_AFTER_RESUME_MS:2600',
    });
    assert.equal(postResumeTimeout.ok, false);
    assert.equal(postResumeTimeout.code, 'SPAWN_ANCHOR_TIMEOUT');
    assert.equal(postResumeTimeout.cleanup.ok, true);
    assert.equal(postResumeTimeout.cleanup.status, 'TARGET_TERMINATED');
    assert.ok(postResumeTimeout.cleanup.detail.includes('Post-resume'));
    assert.ok(Number.isInteger(postResumeTimeout.cleanup.targetPid) && postResumeTimeout.cleanup.targetPid > 0);
    assert.equal((await inspectWindowsProcess(postResumeTimeout.cleanup.targetPid)).status, 'NOT_FOUND');

    // 3. JS receives RESUMED but final commit acknowledgement is lost -> helper times out & cleans up target.
    const droppedCommit = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 5000,
      commitTimeoutMs: 500,
      cleanupTimeoutMs: 5000,
      _testDropCommitAck: true,
    });
    assert.equal(droppedCommit.ok, false);
    assert.equal(droppedCommit.code, 'SPAWN_PIPE_DISCONNECTED');
    assert.equal(droppedCommit.cleanup.ok, true);
    assert.equal(droppedCommit.cleanup.status, 'TARGET_TERMINATED');
    assert.ok(droppedCommit.cleanup.detail.includes('Post-resume'));
    assert.ok(Number.isInteger(droppedCommit.cleanup.targetPid) && droppedCommit.cleanup.targetPid > 0);
    assert.equal((await inspectWindowsProcess(droppedCommit.cleanup.targetPid)).status, 'NOT_FOUND');

    // 4. Socket disconnect immediately after ResumeThread -> post-resume target terminated & NOT_FOUND.
    const disconnectAfterResume = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      cleanupTimeoutMs: 4000,
      _testFaultStage: 'DISCONNECT_AFTER_RESUME',
    });
    assert.equal(disconnectAfterResume.ok, false);
    assert.equal(disconnectAfterResume.code, 'SPAWN_PIPE_DISCONNECTED');
    assert.equal(disconnectAfterResume.cleanup.ok, true);
    assert.equal(disconnectAfterResume.cleanup.status, 'TARGET_TERMINATED');
    assert.ok(disconnectAfterResume.cleanup.detail.includes('Post-resume'));
    assert.ok(Number.isInteger(disconnectAfterResume.cleanup.targetPid) && disconnectAfterResume.cleanup.targetPid > 0);
    assert.equal((await inspectWindowsProcess(disconnectAfterResume.cleanup.targetPid)).status, 'NOT_FOUND');

    // 5. Malformed or wrong-PID RESUMED -> rejected & target terminated -> NOT_FOUND.
    for (const stage of ['SEND_WRONG_PID_RESUMED', 'SEND_MALFORMED_RESUMED']) {
      const invalidResumed = await spawnWithWin32Anchor(process.execPath, [hangScript], {
        cwd: tmpRoot,
        anchorTimeoutMs: 6000,
        commitTimeoutMs: 2000,
        cleanupTimeoutMs: 4000,
        _testFaultStage: stage,
      });
      assert.equal(invalidResumed.ok, false);
      assert.equal(invalidResumed.code, 'SPAWN_RESUMED_INVALID');
      assert.equal(invalidResumed.cleanup.ok, true);
      assert.equal(invalidResumed.cleanup.status, 'TARGET_TERMINATED');
      assert.ok(invalidResumed.rejectedAttempts.includes('WRONG_OR_MALFORMED_RESUMED'));
      assert.ok(Number.isInteger(invalidResumed.cleanup.targetPid) && invalidResumed.cleanup.targetPid > 0);
      assert.equal((await inspectWindowsProcess(invalidResumed.cleanup.targetPid)).status, 'NOT_FOUND');
    }

    // 6. Out-of-order OWNERSHIP_COMMITTED before RESUMED & duplicate/replayed commit acknowledgements.
    const outOfOrder = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      commitTimeoutMs: 2000,
      cleanupTimeoutMs: 4000,
      _testFaultStage: 'SEND_PREMATURE_COMMITTED',
    });
    assert.equal(outOfOrder.ok, false);
    assert.equal(outOfOrder.code, 'SPAWN_CONTROL_OUT_OF_ORDER');
    assert.equal(outOfOrder.cleanup.ok, true);
    assert.equal(outOfOrder.cleanup.status, 'TARGET_TERMINATED');
    assert.ok(outOfOrder.rejectedAttempts.includes('OUT_OF_ORDER_CONTROL_MESSAGE'));
    assert.ok(Number.isInteger(outOfOrder.cleanup.targetPid) && outOfOrder.cleanup.targetPid > 0);
    assert.equal((await inspectWindowsProcess(outOfOrder.cleanup.targetPid)).status, 'NOT_FOUND');

    let replayPipePath = null;
    let replayToken = null;
    const dupCommit = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      commitTimeoutMs: 2000,
      cleanupTimeoutMs: 4000,
      _testSendDuplicateCommit: true,
      _testFaultStage: 'SEND_DUPLICATE_COMMITTED',
      _onPipeListening: ({ pipePath, authToken }) => {
        replayPipePath = pipePath;
        replayToken = authToken;
      },
    });
    assert.equal(dupCommit.ok, true);
    activeToCleanup.push(dupCommit.pid);
    // Attempt rogue second pipe connection replaying COMMIT_OWNERSHIP after commit
    const replayClosed = await new Promise((resolve) => {
      const sock = net.connect(replayPipePath, () => {
        sock.write(`COMMIT_OWNERSHIP|${dupCommit.pid}|${replayToken}\n`);
      });
      sock.on('error', () => resolve(true));
      sock.on('close', () => resolve(true));
      setTimeout(() => resolve(true), 250);
    });
    assert.equal(replayClosed, true);
    await terminateProcessByPid(dupCommit.pid);
    assert.equal((await inspectWindowsProcess(dupCommit.pid)).status, 'NOT_FOUND');

    // 7. Helper receives ABORT while awaiting final ownership commit -> post-resume target terminated -> NOT_FOUND.
    const abortOnResumed = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      commitTimeoutMs: 2000,
      cleanupTimeoutMs: 4000,
      _testAbortOnResumed: true,
    });
    assert.equal(abortOnResumed.ok, false);
    assert.equal(abortOnResumed.code, 'SPAWN_COMMIT_ABORTED');
    assert.equal(abortOnResumed.cleanup.ok, true);
    assert.equal(abortOnResumed.cleanup.status, 'TARGET_TERMINATED');
    assert.ok(abortOnResumed.cleanup.detail.includes('Post-resume'));
    assert.ok(Number.isInteger(abortOnResumed.cleanup.targetPid) && abortOnResumed.cleanup.targetPid > 0);
    assert.equal((await inspectWindowsProcess(abortOnResumed.cleanup.targetPid)).status, 'NOT_FOUND');

    // 8. Helper cleanup timeout and explicit TARGET_CLEANUP_FAILED -> SPAWN_ANCHOR_CLEANUP_UNVERIFIED.
    const cleanupFailed = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      commitTimeoutMs: 2000,
      cleanupTimeoutMs: 4000,
      _testFaultStage: 'SIMULATE_TARGET_CLEANUP_TIMEOUT',
    });
    assert.equal(cleanupFailed.ok, false);
    assert.equal(cleanupFailed.code, 'SPAWN_ANCHOR_CLEANUP_UNVERIFIED');
    assert.equal(cleanupFailed.cleanup.ok, false);
    assert.equal(cleanupFailed.cleanup.status, 'TARGET_CLEANUP_FAILED');
    assert.ok(Number.isInteger(cleanupFailed.cleanup.targetPid) && cleanupFailed.cleanup.targetPid > 0);
    activeToCleanup.push(cleanupFailed.cleanup.targetPid);
    assert.equal((await inspectWindowsProcess(cleanupFailed.cleanup.targetPid)).status, 'FOUND');
    await terminateProcessByPid(cleanupFailed.cleanup.targetPid);
    assert.equal((await inspectWindowsProcess(cleanupFailed.cleanup.targetPid)).status, 'NOT_FOUND');

    // 9 & 10. Both MCP and Extension Host probe paths enforce post-resume abort cleanup & zero leaked targets.
    for (const kind of ['mcp', 'host']) {
      const probes = createBridgeProbes({
        mcpEntryScript: hangScript,
        hostEntryScript: hangScript,
        probeTimeoutMs: 5000,
        loadWorkerTokenFn: async () => ({ ok: true, token: 'wrk_dummy' }),
        loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy' }),
        inspectEdgeNativeMessagingFn: async () => ({ status: 'VERIFIED_OK', registryStatus: 'REGISTERED' }),
        spawnAnchoredProbeFn: (exe, args, opts) => spawnWithWin32Anchor(exe, args, {
          ...opts,
          _testAbortOnResumed: true,
        }),
      });
      const out = kind === 'mcp'
        ? await probes.probeMcpBridge({ brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } } })
        : await probes.probeExtensionBridge({ brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } } });
      assert.equal(out.ok, false);
      assert.equal(out.code, 'SPAWN_COMMIT_ABORTED');
      assert.equal(out.cleanup.ok, true);
      assert.equal(out.cleanup.status, 'TARGET_TERMINATED');
      assert.ok(Number.isInteger(out.cleanup.targetPid) && out.cleanup.targetPid > 0);
      assert.equal((await inspectWindowsProcess(out.cleanup.targetPid)).status, 'NOT_FOUND');
    }
  } finally {
    for (const pid of activeToCleanup) {
      if (Number.isInteger(pid) && pid > 0) {
        try { await terminateProcessByPid(pid); } catch {}
      }
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GOV-P2-4.3-C1-R6: Recoverable ownership transfer when OWNERSHIP_COMMITTED is lost or rejected', async () => {
  const tmpRoot = makeTempDir('gov-p2-4-3-c1-r6-');
  const activeToCleanup = [];
  try {
    const hangScript = path.join(tmpRoot, 'hang.js');
    fs.writeFileSync(hangScript, 'setInterval(() => {}, 1000);\n', 'utf8');

    // 1. Normal successful ownership handoff.
    const normalRes = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      commitTimeoutMs: 2000,
      cleanupTimeoutMs: 4000,
    });
    assert.equal(normalRes.ok, true);
    assert.ok(Number.isInteger(normalRes.pid) && normalRes.pid > 0);
    activeToCleanup.push(normalRes.pid);
    assert.equal((await inspectWindowsProcess(normalRes.pid)).status, 'FOUND');
    await terminateProcessByPid(normalRes.pid);
    assert.equal((await inspectWindowsProcess(normalRes.pid)).status, 'NOT_FOUND');

    // 2. Lost OWNERSHIP_COMMITTED after helper transferred ownership -> JS recovers cleanup via verified handle.
    const droppedCommitted = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      commitTimeoutMs: 2000,
      cleanupTimeoutMs: 4000,
      _testFaultStage: 'DROP_COMMITTED_ACK',
    });
    assert.equal(droppedCommitted.ok, false);
    assert.equal(droppedCommitted.code, 'SPAWN_PIPE_DISCONNECTED');
    assert.equal(droppedCommitted.cleanup.ok, true);
    assert.equal(droppedCommitted.cleanup.recoveryUsed, true);
    assert.equal(droppedCommitted.cleanup.status, 'RECOVERED_HANDLE_TERMINATED');
    assert.equal(droppedCommitted.cleanup.helperExited, true);
    assert.ok(Number.isInteger(droppedCommitted.cleanup.targetPid) && droppedCommitted.cleanup.targetPid > 0);
    assert.equal((await inspectWindowsProcess(droppedCommitted.cleanup.targetPid)).status, 'NOT_FOUND');

    // 3. Rejected/wrong-PID OWNERSHIP_COMMITTED after helper transferred ownership -> JS recovers cleanup (and MCP/Host parity).
    const wrongCommitted = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      commitTimeoutMs: 2000,
      cleanupTimeoutMs: 4000,
      _testFaultStage: 'SEND_WRONG_COMMITTED_ACK',
    });
    assert.equal(wrongCommitted.ok, false);
    assert.equal(wrongCommitted.code, 'SPAWN_COMMIT_INVALID');
    assert.equal(wrongCommitted.cleanup.ok, true);
    assert.equal(wrongCommitted.cleanup.recoveryUsed, true);
    assert.equal(wrongCommitted.cleanup.status, 'RECOVERED_HANDLE_TERMINATED');
    assert.equal(wrongCommitted.cleanup.helperExited, true);
    assert.ok(Number.isInteger(wrongCommitted.cleanup.targetPid) && wrongCommitted.cleanup.targetPid > 0);
    assert.equal((await inspectWindowsProcess(wrongCommitted.cleanup.targetPid)).status, 'NOT_FOUND');

    for (const kind of ['mcp', 'host']) {
      const probes = createBridgeProbes({
        mcpEntryScript: hangScript,
        hostEntryScript: hangScript,
        probeTimeoutMs: 5000,
        cleanupTimeoutMs: 4000,
        loadWorkerTokenFn: async () => ({ ok: true, token: 'wrk_dummy' }),
        loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy' }),
        inspectEdgeNativeMessagingFn: async () => ({ status: 'VERIFIED_OK', registryStatus: 'REGISTERED' }),
        spawnAnchoredProbeFn: (exe, args, opts) => spawnWithWin32Anchor(exe, args, {
          ...opts,
          _testFaultStage: 'DROP_COMMITTED_ACK',
        }),
      });
      const out = kind === 'mcp'
        ? await probes.probeMcpBridge({ brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } } })
        : await probes.probeExtensionBridge({ brokerStatus: { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } } });
      assert.equal(out.ok, false);
      assert.equal(out.code, 'SPAWN_PIPE_DISCONNECTED');
      assert.equal(out.cleanup.ok, true);
      assert.equal(out.cleanup.recoveryUsed, true);
      assert.equal(out.cleanup.status, 'RECOVERED_HANDLE_TERMINATED');
      assert.ok(Number.isInteger(out.cleanup.targetPid) && out.cleanup.targetPid > 0);
      assert.equal((await inspectWindowsProcess(out.cleanup.targetPid)).status, 'NOT_FOUND');
    }

    // 4. Identity mismatch during recovery: cleanup refuses to terminate unrelated/mismatched process.
    let mismatchTermCalls = 0;
    const mismatchRecovery = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      commitTimeoutMs: 2000,
      cleanupTimeoutMs: 4000,
      _testFaultStage: 'DROP_COMMITTED_ACK',
      openProcessHandleFn: async (pid) => ({
        status: 'OPENED',
        async queryIdentity() {
          return {
            status: 'FOUND',
            exists: true,
            pid,
            executablePath: 'C:\\other\\unrelated.exe',
            commandLine: 'unrelated.exe',
            ownerSid: 'S-1-5-21-1000-2000-3000-1001',
            creationDate: new Date().toISOString(),
          };
        },
        async terminateAndWait() {
          mismatchTermCalls += 1;
          return { ok: true };
        },
        async close() {},
      }),
    });
    assert.equal(mismatchRecovery.ok, false);
    assert.equal(mismatchRecovery.code, 'SPAWN_ANCHOR_CLEANUP_UNVERIFIED');
    assert.equal(mismatchRecovery.cleanup.ok, false);
    assert.equal(mismatchRecovery.cleanup.recoveryUsed, true);
    assert.equal(mismatchRecovery.cleanup.code, 'PROCESS_IDENTITY_MISMATCH');
    assert.equal(mismatchTermCalls, 0);
    assert.ok(Number.isInteger(mismatchRecovery.cleanup.targetPid) && mismatchRecovery.cleanup.targetPid > 0);
    activeToCleanup.push(mismatchRecovery.cleanup.targetPid);
    assert.equal((await inspectWindowsProcess(mismatchRecovery.cleanup.targetPid)).status, 'FOUND');
    await terminateProcessByPid(mismatchRecovery.cleanup.targetPid);
    assert.equal((await inspectWindowsProcess(mismatchRecovery.cleanup.targetPid)).status, 'NOT_FOUND');

    // 5. Cleanup failure during recovery is reported honestly, never as success.
    const failedRecovery = await spawnWithWin32Anchor(process.execPath, [hangScript], {
      cwd: tmpRoot,
      anchorTimeoutMs: 6000,
      commitTimeoutMs: 2000,
      cleanupTimeoutMs: 4000,
      _testFaultStage: 'DROP_COMMITTED_ACK',
      openProcessHandleFn: async (pid) => ({
        status: 'OPENED',
        async queryIdentity() {
          return inspectWindowsProcess(pid);
        },
        async terminateAndWait() {
          return {
            ok: false,
            status: 'CLEANUP_TIMEOUT',
            code: 'PROBE_CLEANUP_TIMEOUT',
            error: 'Simulated handle wait timeout during ownership recovery',
          };
        },
        async close() {},
      }),
    });
    assert.equal(failedRecovery.ok, false);
    assert.equal(failedRecovery.code, 'SPAWN_ANCHOR_CLEANUP_UNVERIFIED');
    assert.equal(failedRecovery.cleanup.ok, false);
    assert.equal(failedRecovery.cleanup.recoveryUsed, true);
    assert.equal(failedRecovery.cleanup.status, 'CLEANUP_TIMEOUT');
    assert.equal(failedRecovery.cleanup.code, 'PROBE_CLEANUP_TIMEOUT');
    assert.ok(Number.isInteger(failedRecovery.cleanup.targetPid) && failedRecovery.cleanup.targetPid > 0);
    activeToCleanup.push(failedRecovery.cleanup.targetPid);
    assert.equal((await inspectWindowsProcess(failedRecovery.cleanup.targetPid)).status, 'FOUND');
    await terminateProcessByPid(failedRecovery.cleanup.targetPid);
    assert.equal((await inspectWindowsProcess(failedRecovery.cleanup.targetPid)).status, 'NOT_FOUND');
  } finally {
    for (const pid of activeToCleanup) {
      if (Number.isInteger(pid) && pid > 0) {
        try { await terminateProcessByPid(pid); } catch {}
      }
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GOV-P2-4.5-C2: probeExtensionBridge aligns with real inspectEdgeNativeMessaging VERIFIED_OK contract', async () => {
  const tmpRoot = makeTempDir('gov-p2-45-c2-');
  const launcherPath = path.join(tmpRoot, 'host-launcher.cmd');
  const manifestPath = path.join(tmpRoot, 'com.governance.broker_bridge.edge.json');
  const expectedExtId = 'oedbgdahjdbpahemcfnmjcleccdhlgpi';
  fs.writeFileSync(launcherPath, '@echo off\r\n', 'utf8');
  const writeManifest = (overrides = {}) => {
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        name: 'com.governance.broker_bridge',
        description: 'Test Native Messaging Host',
        path: launcherPath,
        type: 'stdio',
        allowed_origins: [`chrome-extension://${expectedExtId}/`],
        ...overrides,
      }),
      'utf8'
    );
  };
  writeManifest();

  const healthyBroker = { state: LIFECYCLE_STATES.RUNNING_SUPERVISED, health: { ok: true } };

  try {
    assert.equal(EDGE_NM_VALID_STATUS, 'VERIFIED_OK');

    // 1. Real inspectEdgeNativeMessaging() -> VERIFIED_OK invokes Host probe and reaches READY;
    //    autostart-coordinator preserves extensionConnected === null.
    let hostProbeCalled = 0;
    const realNmInspector = () => inspectEdgeNativeMessaging({
      readRegistryFn: async () => ({ status: 'FOUND', value: manifestPath, error: null }),
    });
    const probesOk = createBridgeProbes({
      inspectEdgeNativeMessagingFn: realNmInspector,
      loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy_test_token' }),
      runHostProbeFn: async () => {
        hostProbeCalled += 1;
        return { ok: true, state: 'READY', code: null, error: null, details: { op: 'health', brokerOk: true } };
      },
    });
    const okRes = await probesOk.probeExtensionBridge({ brokerStatus: healthyBroker });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.state, 'READY');
    assert.equal(hostProbeCalled, 1);

    const coordinator = createAutostartCoordinator({
      supervisor: {
        async getStatus() {
          return { ...healthyBroker, ownership: 'SUPERVISED', pid: 1234, port: 5761, credentialsOk: true };
        },
      },
      bridgeProbes: probesOk,
    });
    const extCoordRes = await coordinator.probeExtension();
    assert.equal(extCoordRes.ok, true);
    assert.equal(extCoordRes.component.state, 'READY');
    assert.equal(extCoordRes.component.extensionConnected, null);

    // 2. Valid VERIFIED_OK registration still fails closed on Broker unavailable, missing PET, or Host probe failure.
    const noBrokerRes = await probesOk.probeExtensionBridge({ brokerStatus: { state: LIFECYCLE_STATES.STOPPED, health: null } });
    assert.equal(noBrokerRes.ok, false);
    assert.equal(noBrokerRes.state, 'DEGRADED');
    assert.equal(noBrokerRes.code, 'BROKER_UNAVAILABLE');

    const emptyCredDir = path.join(tmpRoot, 'empty-creds');
    fs.mkdirSync(emptyCredDir, { recursive: true });
    const missingPetProbes = createBridgeProbes({
      credentialDir: emptyCredDir,
      inspectEdgeNativeMessagingFn: realNmInspector,
    });
    const missingPetRes = await missingPetProbes.probeExtensionBridge({ brokerStatus: healthyBroker });
    assert.equal(missingPetRes.ok, false);
    assert.equal(missingPetRes.state, 'ERROR');

    const hostFailProbes = createBridgeProbes({
      inspectEdgeNativeMessagingFn: realNmInspector,
      loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy_test_token' }),
      runHostProbeFn: async () => ({ ok: false, state: 'ERROR', code: 'HOST_HEALTH_FAILED', error: 'Simulated Host failure' }),
    });
    const hostFailRes = await hostFailProbes.probeExtensionBridge({ brokerStatus: healthyBroker });
    assert.equal(hostFailRes.ok, false);
    assert.equal(hostFailRes.state, 'ERROR');
    assert.equal(hostFailRes.code, 'HOST_HEALTH_FAILED');

    // 3. Real inspectEdgeNativeMessaging() failure modes fail closed BEFORE invoking runHostProbeFn.
    const failureScenarios = [
      {
        name: 'UNKNOWN registry',
        regFn: async () => ({ status: 'UNKNOWN', value: null, error: 'Registry unreadable' }),
        expState: 'UNKNOWN',
        expCode: 'EDGE_REGISTRY_UNREADABLE',
      },
      {
        name: 'NOT_REGISTERED',
        regFn: async () => ({ status: 'NOT_REGISTERED', value: null, error: 'Not found' }),
        expState: 'DEGRADED',
        expCode: 'NOT_REGISTERED',
      },
      {
        name: 'MANIFEST_MISSING',
        regFn: async () => ({ status: 'FOUND', value: path.join(tmpRoot, 'missing.json'), error: null }),
        expState: 'DEGRADED',
        expCode: 'MANIFEST_MISSING',
      },
      {
        name: 'MANIFEST_INVALID',
        setup: () => fs.writeFileSync(manifestPath, '{bad-json', 'utf8'),
        regFn: async () => ({ status: 'FOUND', value: manifestPath, error: null }),
        expState: 'DEGRADED',
        expCode: 'MANIFEST_INVALID',
      },
      {
        name: 'HOST_NAME_MISMATCH',
        setup: () => writeManifest({ name: 'wrong.host.name' }),
        regFn: async () => ({ status: 'FOUND', value: manifestPath, error: null }),
        expState: 'DEGRADED',
        expCode: 'HOST_NAME_MISMATCH',
      },
      {
        name: 'LAUNCHER_MISSING',
        setup: () => writeManifest({ path: path.join(tmpRoot, 'missing-launcher.cmd') }),
        regFn: async () => ({ status: 'FOUND', value: manifestPath, error: null }),
        expState: 'DEGRADED',
        expCode: 'LAUNCHER_MISSING',
      },
      {
        name: 'EXTENSION_ID_MISMATCH',
        setup: () => writeManifest({ allowed_origins: ['chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/'] }),
        regFn: async () => ({ status: 'FOUND', value: manifestPath, error: null }),
        expState: 'DEGRADED',
        expCode: 'EXTENSION_ID_MISMATCH',
      },
    ];

    for (const sc of failureScenarios) {
      if (sc.setup) sc.setup();
      let called = false;
      const pFail = createBridgeProbes({
        inspectEdgeNativeMessagingFn: () => inspectEdgeNativeMessaging({ readRegistryFn: sc.regFn }),
        loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy_test_token' }),
        runHostProbeFn: async () => {
          called = true;
          return { ok: true, state: 'READY' };
        },
      });
      const rFail = await pFail.probeExtensionBridge({ brokerStatus: healthyBroker });
      assert.equal(called, false, `${sc.name} must not invoke Host probe`);
      assert.equal(rFail.ok, false, `${sc.name} must fail closed`);
      assert.equal(rFail.state, sc.expState, `${sc.name} state`);
      assert.equal(rFail.code, sc.expCode, `${sc.name} code`);
    }

    // 4. Stale mismatched status 'REGISTERED_VALID' is rejected fail-closed without invoking Host probe.
    let staleCalled = false;
    const pStale = createBridgeProbes({
      inspectEdgeNativeMessagingFn: async () => ({ status: 'REGISTERED_VALID', registryStatus: 'REGISTERED' }),
      loadExtensionTokenFn: async () => ({ ok: true, token: 'pet_dummy_test_token' }),
      runHostProbeFn: async () => {
        staleCalled = true;
        return { ok: true, state: 'READY' };
      },
    });
    const rStale = await pStale.probeExtensionBridge({ brokerStatus: healthyBroker });
    assert.equal(staleCalled, false);
    assert.equal(rStale.ok, false);
    assert.equal(rStale.state, 'DEGRADED');
    assert.equal(rStale.code, 'REGISTERED_VALID');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GOV-P2-4.6 & GOV-P2-4.7-C2: Real Broker independent PET and Browser Extension policies integrate with host.js probe and /api/pet/* + /api/browser-extensions/*', async () => {
  const { startBroker } = require('../../broker/src/broker');
  const tmpRoot = makeTempDir('gov-p2-46-pet-oc-');
  const credDir = path.join(tmpRoot, 'Governance', 'credentials');
  const stateDir = path.join(tmpRoot, 'broker-state');
  fs.mkdirSync(credDir, { recursive: true });
  let broker;
  let ocInfo;

  try {
    await provisionRoleCredential('owner', { dir: credDir });
    await provisionRoleCredential('worker', { dir: credDir });
    await provisionRoleCredential('pet', { dir: credDir });
    await provisionRoleCredential('extension', { dir: credDir });
    const ownerTok = await readAndDecryptRoleFile('owner', path.join(credDir, 'owner-token.dpapi.json'));
    const workerTok = await readAndDecryptRoleFile('worker', path.join(credDir, 'worker-token.dpapi.json'));
    const petTok = await readAndDecryptRoleFile('pet', path.join(credDir, 'pet-token.dpapi.json'));
    const extTok = await readAndDecryptRoleFile('extension', path.join(credDir, 'extension-token.dpapi.json'));
    const petFileBefore = fs.readFileSync(path.join(credDir, 'pet-token.dpapi.json'), 'utf8');
    const extFileBefore = fs.readFileSync(path.join(credDir, 'extension-token.dpapi.json'), 'utf8');

    const brokerPort = await getFreePort();
    broker = await startBroker({
      port: brokerPort,
      stateDir,
      token: workerTok,
      ownerToken: ownerTok,
      petToken: petTok,
      extensionToken: extTok,
    });

    const ocPort = await getFreePort();
    const pipePath = `\\\\.\\pipe\\gov-pet-test-${process.pid}-${Date.now()}`;
    const oc = createOwnerConsoleServer({
      port: ocPort,
      brokerPort: broker.port,
      credentialDir: credDir,
      ownerToken: ownerTok,
      bootstrapPipePath: pipePath,
      autoStartOnLaunch: false,
      inspectEdgeNativeMessagingFn: async () => ({
        status: 'VERIFIED_OK',
        registryStatus: 'REGISTERED',
        manifestExists: true,
        launcherExists: true,
        extensionIdConsistent: true,
      }),
      brokerSupervisor: {
        async getStatus() {
          return {
            state: LIFECYCLE_STATES.ATTACHED_EXTERNAL,
            ownership: 'EXTERNAL',
            port: broker.port,
            host: '127.0.0.1',
            pid: process.pid,
            credentialsOk: true,
            health: { ok: true, paused: false, taskCount: 0 },
          };
        },
        async getCredentialsStatus() {
          return {
            ok: true,
            roles: {
              owner: { role: 'owner', status: 'PROVISIONED', ok: true, aclOk: true },
              worker: { role: 'worker', status: 'PROVISIONED', ok: true, aclOk: true },
              pet: { role: 'pet', status: 'PROVISIONED', ok: true, aclOk: true },
              extension: { role: 'extension', status: 'PROVISIONED', ok: true, aclOk: true },
            },
          };
        },
      },
    });
    ocInfo = await oc.start();

    // Authenticate via Named Pipe arm -> launcher-exchange
    const netMod = require('node:net');
    const armRes = await new Promise((resolve, reject) => {
      const sock = netMod.connect(ocInfo.bootstrapPipePath, () => {
        sock.write(JSON.stringify({ action: 'arm_launch_unlock' }) + '\n');
      });
      let buf = '';
      sock.on('data', (c) => {
        buf += c.toString('utf8');
        if (buf.includes('\n')) {
          sock.destroy();
          resolve(JSON.parse(buf.trim()));
        }
      });
      sock.on('error', reject);
    });
    assert.equal(armRes.ok, true);

    const origin = `http://127.0.0.1:${ocInfo.port}`;
    const ex = await httpRequest(ocInfo.port, 'POST', '/api/auth/launcher-exchange', {
      origin,
      'sec-fetch-site': 'same-origin',
    }, {});
    assert.equal(ex.statusCode, 200);
    const cookie = (ex.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
    const csrf = ex.json.csrfToken;

    // 1. Unauthenticated / missing CSRF / missing confirm=true rejected fail-closed for both PET & Browser Extensions.
    assert.equal((await httpRequest(ocInfo.port, 'GET', '/api/pet/status')).statusCode, 401);
    assert.equal((await httpRequest(ocInfo.port, 'GET', '/api/browser-extensions/status')).statusCode, 401);
    assert.equal((await httpRequest(ocInfo.port, 'POST', '/api/pet/disable', { origin, cookie }, { confirm: true })).statusCode, 403);
    assert.equal((await httpRequest(ocInfo.port, 'POST', '/api/browser-extensions/disable', { origin, cookie }, { confirm: true })).statusCode, 403);
    assert.equal((await httpRequest(ocInfo.port, 'POST', '/api/pet/disable', { origin, cookie, 'x-governance-csrf': csrf }, {})).statusCode, 400);
    assert.equal((await httpRequest(ocInfo.port, 'POST', '/api/browser-extensions/disable', { origin, cookie, 'x-governance-csrf': csrf }, {})).statusCode, 400);

    // 2. Initial state: both PET and Browser Extensions enabled.
    const st1 = await httpRequest(ocInfo.port, 'GET', '/api/pet/status', { cookie });
    assert.equal(st1.statusCode, 200);
    assert.equal(st1.json.policy.petEnabled, true);
    assert.equal(st1.json.policy.authoritative, true);
    const extSt1 = await httpRequest(ocInfo.port, 'GET', '/api/browser-extensions/status', { cookie });
    assert.equal(extSt1.statusCode, 200);
    assert.equal(extSt1.json.policy.browserExtensionEnabled, true);
    assert.equal(extSt1.json.policy.authoritative, true);

    // 3. Disable PET -> PET policy is false, Extension policy remains true & Extension probe stays unaffected.
    const disPet = await httpRequest(ocInfo.port, 'POST', '/api/pet/disable', { origin, cookie, 'x-governance-csrf': csrf }, { confirm: true });
    assert.equal(disPet.statusCode, 200);
    assert.equal(disPet.json.ok, true);
    assert.equal(disPet.json.policy.petEnabled, false);
    const extStillEnabled = await httpRequest(ocInfo.port, 'GET', '/api/browser-extensions/status', { cookie });
    assert.equal(extStillEnabled.json.policy.browserExtensionEnabled, true);

    // 4. Disable Browser Extensions -> real host.js probe reports DISABLED_BY_OWNER, both DPAPI files untouched.
    const disExt = await httpRequest(ocInfo.port, 'POST', '/api/browser-extensions/disable', { origin, cookie, 'x-governance-csrf': csrf }, { confirm: true });
    assert.equal(disExt.statusCode, 200);
    assert.equal(disExt.json.ok, true);
    assert.equal(disExt.json.policy.browserExtensionEnabled, false);
    assert.equal(disExt.json.component.state, 'DISABLED_BY_OWNER');
    assert.equal(disExt.json.component.extensionConnected, null);
    assert.equal(fs.readFileSync(path.join(credDir, 'pet-token.dpapi.json'), 'utf8'), petFileBefore);
    assert.equal(fs.readFileSync(path.join(credDir, 'extension-token.dpapi.json'), 'utf8'), extFileBefore);

    // 5. Re-enable Browser Extensions & PET -> both recover cleanly.
    const enExt = await httpRequest(ocInfo.port, 'POST', '/api/browser-extensions/enable', { origin, cookie, 'x-governance-csrf': csrf }, { confirm: true });
    assert.equal(enExt.statusCode, 200);
    assert.equal(enExt.json.policy.browserExtensionEnabled, true);
    assert.equal(enExt.json.component.state, 'READY');
    const enPet = await httpRequest(ocInfo.port, 'POST', '/api/pet/enable', { origin, cookie, 'x-governance-csrf': csrf }, { confirm: true });
    assert.equal(enPet.statusCode, 200);
    assert.equal(enPet.json.policy.petEnabled, true);

    // 6. C2-R1 multi-browser pairing endpoints enforce CSRF, confirm=true, valid browserId, and expose browsers list.
    assert.equal(Array.isArray(extSt1.json.browsers), true);
    assert.equal((await httpRequest(ocInfo.port, 'POST', '/api/browser-extensions/browsers/unknown_browser/pair/start', { origin, cookie, 'x-governance-csrf': csrf }, { confirm: true })).statusCode, 400);
    assert.equal((await httpRequest(ocInfo.port, 'POST', '/api/browser-extensions/browsers/edge/pair/start', { origin, cookie }, { confirm: true })).statusCode, 403);
    assert.equal((await httpRequest(ocInfo.port, 'POST', '/api/browser-extensions/browsers/edge/pair/start', { origin, cookie, 'x-governance-csrf': csrf }, {})).statusCode, 400);
    const pairCancel = await httpRequest(ocInfo.port, 'POST', '/api/browser-extensions/browsers/edge/pair/cancel', { origin, cookie, 'x-governance-csrf': csrf }, { confirm: true });
    assert.equal(pairCancel.statusCode, 200);
    assert.equal(pairCancel.json.cancelled, true);
  } finally {
    if (ocInfo) await ocInfo.close();
    if (broker) await broker.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
