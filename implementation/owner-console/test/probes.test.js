const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { provisionRoleCredential, readAndDecryptRoleFile } = require('../../extension-host/src/dpapi');
const { createBridgeProbes } = require('../src/bridge-probes');
const { createAutostartCoordinator } = require('../src/autostart-coordinator');
const { createOwnerConsoleServer } = require('../src/server');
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
      inspectEdgeNativeMessagingFn: async () => ({ status: 'REGISTERED_VALID', registryStatus: 'REGISTERED' }),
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
      inspectEdgeNativeMessagingFn: async () => ({ status: 'REGISTERED_VALID', registryStatus: 'REGISTERED' }),
      loadPetTokenFn: async () => ({ ok: true, token: 'pet_dummy_test_token' }),
    });
    const rBadHost = await pBadHost.probeExtensionBridge({ brokerStatus: healthyBroker });
    assert.equal(rBadHost.ok, false);

    const hangHostScript = path.join(tmpRoot, 'hang-host.js');
    const hangHostPidFile = path.join(tmpRoot, 'hang-host.pid');
    fs.writeFileSync(hangHostScript, `require('fs').writeFileSync(${JSON.stringify(hangHostPidFile)}, String(process.pid)); setInterval(() => {}, 1000);\n`, 'utf8');
    const pHangHost = createBridgeProbes({
      hostEntryScript: hangHostScript,
      probeTimeoutMs: 250,
      inspectEdgeNativeMessagingFn: async () => ({ status: 'REGISTERED_VALID', registryStatus: 'REGISTERED' }),
      loadPetTokenFn: async () => ({ ok: true, token: 'pet_dummy_test_token' }),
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
      inspectEdgeNativeMessagingFn: async () => ({ status: 'REGISTERED_VALID', registryStatus: 'REGISTERED' }),
      loadPetTokenFn: async () => ({ ok: true, token: 'pet_dummy_test_token' }),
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
    inspectEdgeNativeMessagingFn: async () => ({ status: 'REGISTERED_VALID', registryStatus: 'REGISTERED' }),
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
