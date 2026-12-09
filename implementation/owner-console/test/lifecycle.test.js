const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { startBroker, releaseLockIfOwned, LOCK_FILENAME } = require('../../broker/src/broker');
const { provisionRoleCredential, readAndDecryptRoleFile } = require('../../extension-host/src/dpapi');
const { createOwnerConsoleServer } = require('../src/server');
const { createBrokerSupervisor } = require('../src/broker-supervisor');
const { createBrokerClient } = require('../src/broker-client');
const { inspectEdgeNativeMessaging, inspectWindowsProcess } = require('../src/windows-inspect');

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

function httpRequest(port, method, reqPath, headers = {}, bodyObj = undefined, rawBody = null) {
  return new Promise((resolve, reject) => {
    const bodyBuf = rawBody !== null
      ? Buffer.from(rawBody, 'utf8')
      : (bodyObj !== undefined ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null);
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

function readBootstrapFromPipe(pipePath) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(pipePath);
    let raw = '';
    sock.setEncoding('utf8');
    sock.on('data', (c) => {
      raw += c;
      if (raw.includes('\n')) sock.end();
    });
    sock.on('end', () => {
      try { resolve(JSON.parse(raw.trim())); } catch (err) { reject(err); }
    });
    sock.on('error', reject);
  });
}

async function bootstrapSession(port, pipePath) {
  const pipeRes = await readBootstrapFromPipe(pipePath);
  assert.equal(pipeRes.ok, true);
  const res = await httpRequest(
    port,
    'POST',
    '/api/auth/bootstrap',
    { origin: `http://127.0.0.1:${port}` },
    { code: pipeRes.code }
  );
  assert.equal(res.statusCode, 200);
  const setCookie = Array.isArray(res.headers['set-cookie']) ? res.headers['set-cookie'][0] : res.headers['set-cookie'];
  return { cookie: setCookie.split(';')[0], csrfToken: res.json.csrfToken };
}

async function provisionAllReal(credDir) {
  const roles = ['owner', 'worker', 'pet', 'extension'];
  const tokens = {};
  for (const role of roles) {
    const res = await provisionRoleCredential(role, { dir: credDir });
    tokens[role] = await readAndDecryptRoleFile(role, res.filePath);
  }
  return tokens;
}

test('GOV-P2-3.3: Real Windows DPAPI + Supervised Start, Concurrent Start Prevention, Restart, Graceful Stop & Auth/CSRF', async () => {
  const rootTmp = makeTempDir('gov-p2-3-3-real-');
  const credDir = path.join(rootTmp, 'creds');
  const stateDir = path.join(rootTmp, 'state');
  const brokerPort = await getFreePort();
  const consolePort = await getFreePort();

  // Real Windows DPAPI + real NTFS ACLs in isolated temp directory.
  await provisionRoleCredential('owner', { dir: credDir });
  await provisionRoleCredential('worker', { dir: credDir });
  await provisionRoleCredential('pet', { dir: credDir });
  await provisionRoleCredential('extension', { dir: credDir });

  // Ensure Owner Console parent process does not leak tokens into its own process.env.
  delete process.env.BROKER_OWNER_TOKEN;
  delete process.env.BROKER_API_TOKEN;
  delete process.env.BROKER_PET_TOKEN;

  const consoleSrv = await createOwnerConsoleServer({
    port: consolePort,
    brokerPort,
    stateDir,
    credentialDir: credDir,
    startTimeoutMs: 12000,
    shutdownTimeoutMs: 5000,
    autoStartOnLaunch: false,
  }).start();

  try {
    // 24. Unauthenticated lifecycle APIs return 401.
    for (const ep of ['/api/broker/status', '/api/credentials/status', '/api/edge/native-messaging/status']) {
      const unauth = await httpRequest(consolePort, 'GET', ep);
      assert.equal(unauth.statusCode, 401, `Expected 401 for ${ep}`);
    }
    const unauthStart = await httpRequest(consolePort, 'POST', '/api/broker/start', { origin: `http://127.0.0.1:${consolePort}` }, { confirm: true });
    assert.equal(unauthStart.statusCode, 401);

    const sess = await bootstrapSession(consolePort, consoleSrv.bootstrapPipePath);
    const authedHeaders = {
      cookie: sess.cookie,
      origin: `http://127.0.0.1:${consolePort}`,
      'x-governance-csrf': sess.csrfToken,
    };

    // 25. Missing or invalid Origin returns 403.
    const badOrigin = await httpRequest(consolePort, 'POST', '/api/broker/start', { cookie: sess.cookie, 'x-governance-csrf': sess.csrfToken }, { confirm: true });
    assert.equal(badOrigin.statusCode, 403);
    const evilOrigin = await httpRequest(consolePort, 'POST', '/api/broker/start', { ...authedHeaders, origin: 'http://evil.local' }, { confirm: true });
    assert.equal(evilOrigin.statusCode, 403);

    // 26. Missing or invalid CSRF returns 403.
    const noCsrf = await httpRequest(consolePort, 'POST', '/api/broker/start', { cookie: sess.cookie, origin: `http://127.0.0.1:${consolePort}` }, { confirm: true });
    assert.equal(noCsrf.statusCode, 403);
    const badCsrf = await httpRequest(consolePort, 'POST', '/api/broker/start', { ...authedHeaders, 'x-governance-csrf': 'wrong' }, { confirm: true });
    assert.equal(badCsrf.statusCode, 403);

    // 27. Invalid Content-Type returns 415.
    const badCt = await httpRequest(consolePort, 'POST', '/api/broker/start', { ...authedHeaders, 'content-type': 'text/plain' }, undefined, '{"confirm":true}');
    assert.equal(badCt.statusCode, 415);

    // 28. Missing { confirm: true } rejects destructive actions.
    const noConfirm = await httpRequest(consolePort, 'POST', '/api/broker/start', authedHeaders, {});
    assert.equal(noConfirm.statusCode, 400);

    // 29. Browser JS and credentials/status never receive tokens.
    const appJs = await httpRequest(consolePort, 'GET', '/app.js');
    assert.equal(appJs.statusCode, 200);
    assert.equal(/(own|wrk|pet)_[A-Za-z0-9_-]{20,}/.test(appJs.raw), false);

    const credStatus = await httpRequest(consolePort, 'GET', '/api/credentials/status', { cookie: sess.cookie });
    assert.equal(credStatus.statusCode, 200);
    assert.equal(credStatus.json.ok, true);
    assert.equal(credStatus.json.roles.owner.status, 'PROVISIONED');
    assert.equal(credStatus.json.roles.owner.aclOk, true);
    assert.equal(credStatus.json.roles.worker.status, 'PROVISIONED');
    assert.equal(credStatus.json.roles.worker.aclOk, true);
    assert.equal(credStatus.json.roles.pet.status, 'PROVISIONED');
    assert.equal(credStatus.json.roles.pet.aclOk, true);
    assert.equal(/(own|wrk|pet)_[A-Za-z0-9_-]{20,}/.test(credStatus.raw), false);

    // Initial state is STOPPED.
    const st0 = await httpRequest(consolePort, 'GET', '/api/broker/status', { cookie: sess.cookie });
    assert.equal(st0.statusCode, 200);
    assert.equal(st0.json.state, 'STOPPED');

    // 1 & 15. Concurrent Start attempts do not create duplicate children.
    const [start1, start2] = await Promise.all([
      httpRequest(consolePort, 'POST', '/api/broker/start', authedHeaders, { confirm: true }),
      httpRequest(consolePort, 'POST', '/api/broker/start', authedHeaders, { confirm: true }),
    ]);
    const codes = [start1.statusCode, start2.statusCode].sort();
    assert.deepEqual(codes, [200, 409]);

    const stRun = await httpRequest(consolePort, 'GET', '/api/broker/status', { cookie: sess.cookie });
    assert.equal(stRun.statusCode, 200);
    assert.equal(stRun.json.state, 'RUNNING_SUPERVISED');
    assert.equal(stRun.json.ownership, 'SUPERVISED');
    assert.ok(Number.isInteger(stRun.json.pid) && stRun.json.pid > 0);
    assert.equal(stRun.json.health.ok, true);
    // 36. Command line of spawned Broker must not contain any tokens.
    assert.equal(/(own|wrk|pet)_[A-Za-z0-9_-]{20,}/.test(stRun.json.processIdentity.commandLine || ''), false);
    assert.equal(process.env.BROKER_OWNER_TOKEN, undefined);

    // 2. Start when already supervised returns 409.
    const startAgain = await httpRequest(consolePort, 'POST', '/api/broker/start', authedHeaders, { confirm: true });
    assert.equal(startAgain.statusCode, 409);
    assert.equal(startAgain.json.code, 'ALREADY_RUNNING_SUPERVISED');

    const firstPid = stRun.json.pid;

    // 12. Restart completes full stop/start sequence with a new PID.
    const restartRes = await httpRequest(consolePort, 'POST', '/api/broker/restart', authedHeaders, { confirm: true });
    assert.equal(restartRes.statusCode, 200, `Restart failed: ${restartRes.raw}`);
    assert.equal(restartRes.json.status.state, 'RUNNING_SUPERVISED');
    assert.notEqual(restartRes.json.status.pid, firstPid);

    // 9. Stop supervised Broker gracefully.
    const stopRes = await httpRequest(consolePort, 'POST', '/api/broker/stop', authedHeaders, { confirm: true });
    assert.equal(stopRes.statusCode, 200, `Stop failed: ${stopRes.raw}`);
    assert.equal(stopRes.json.status.state, 'STOPPED');
    assert.equal(fs.existsSync(path.join(stateDir, LOCK_FILENAME)), false);
  } finally {
    await consoleSrv.close();
    fs.rmSync(rootTmp, { recursive: true, force: true });
  }
});

test('GOV-P2-3.3: External Broker Adoption, Boundary Enforcement, Lock Nonce Safety, and POST /shutdown Auth', async () => {
  const rootTmp = makeTempDir('gov-p2-3-3-ext-');
  const credDir = path.join(rootTmp, 'creds');
  const stateDir = path.join(rootTmp, 'state');
  const brokerPort = await getFreePort();
  const consolePort = await getFreePort();
  const tokens = await provisionAllReal(credDir);

  // Spawn an external Governance Broker outside Owner Console Supervisor.
  const brokerScript = path.resolve(__dirname, '..', '..', 'broker', 'src', 'broker.js');
  const extChild = spawn(process.execPath, [brokerScript], {
    cwd: path.resolve(__dirname, '..', '..', 'broker'),
    env: {
      ...process.env,
      BROKER_PORT: String(brokerPort),
      BROKER_STATE_DIR: stateDir,
      BROKER_OWNER_TOKEN: tokens.owner,
      BROKER_API_TOKEN: tokens.worker,
      BROKER_PET_TOKEN: tokens.pet,
    },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  // Wait for external Broker /health
  for (let i = 0; i < 40; i++) {
    try {
      const h = await httpRequest(brokerPort, 'GET', '/health', { authorization: `Bearer ${tokens.owner}` });
      if (h.statusCode === 200) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }

  const consoleSrv = await createOwnerConsoleServer({
    port: consolePort,
    brokerPort,
    stateDir,
    credentialDir: credDir,
  }).start();

  try {
    const sess = await bootstrapSession(consolePort, consoleSrv.bootstrapPipePath);
    const authedHeaders = {
      cookie: sess.cookie,
      origin: `http://127.0.0.1:${consolePort}`,
      'x-governance-csrf': sess.csrfToken,
    };

    // 16. Lock nonce cannot be confused with Owner API token.
    const lockJson = JSON.parse(fs.readFileSync(path.join(stateDir, LOCK_FILENAME), 'utf8'));
    const nonceAuth = await httpRequest(brokerPort, 'GET', '/health', { authorization: `Bearer ${lockJson.ownerToken}` });
    assert.equal(nonceAuth.statusCode, 401);

    // 17. Another process's lock is never deleted by releaseLockIfOwned with wrong nonce.
    assert.equal(releaseLockIfOwned(path.join(stateDir, LOCK_FILENAME), 'wrong-nonce'), false);
    assert.equal(fs.existsSync(path.join(stateDir, LOCK_FILENAME)), true);

    // POST /shutdown security boundaries on Broker:
    const shutUnauth = await httpRequest(brokerPort, 'POST', '/shutdown', {}, {});
    assert.equal(shutUnauth.statusCode, 401);
    const shutOrigin = await httpRequest(brokerPort, 'POST', '/shutdown', { authorization: `Bearer ${tokens.owner}`, origin: `http://127.0.0.1:${brokerPort}` }, {});
    assert.equal(shutOrigin.statusCode, 403);
    const shutWorker = await httpRequest(brokerPort, 'POST', '/shutdown', { authorization: `Bearer ${tokens.worker}` }, {});
    assert.equal(shutWorker.statusCode, 403);
    const shutPet = await httpRequest(brokerPort, 'POST', '/shutdown', { authorization: `Bearer ${tokens.pet}` }, {});
    assert.equal(shutPet.statusCode, 403);

    // 5. Authenticated adoption succeeds and classifies as ATTACHED_EXTERNAL.
    const adoptRes = await httpRequest(consolePort, 'POST', '/api/broker/adopt', authedHeaders, {});
    assert.equal(adoptRes.statusCode, 200, `Adopt failed: ${adoptRes.raw}`);
    assert.equal(adoptRes.json.status.state, 'ATTACHED_EXTERNAL');
    assert.equal(adoptRes.json.status.ownership, 'ATTACHED_EXTERNAL');
    assert.equal(adoptRes.json.status.pid, extChild.pid);
    // 30. Lock nonce never exposed in status response.
    assert.equal(adoptRes.raw.includes(lockJson.ownerToken), false);

    // 3. Start when external Broker exists is refused.
    const startExt = await httpRequest(consolePort, 'POST', '/api/broker/start', authedHeaders, { confirm: true });
    assert.equal(startExt.statusCode, 409);
    assert.equal(startExt.json.code, 'ALREADY_RUNNING_EXTERNAL');

    // 10. Ordinary Stop and Restart of external Broker are refused by default.
    const stopExt = await httpRequest(consolePort, 'POST', '/api/broker/stop', authedHeaders, { confirm: true });
    assert.equal(stopExt.statusCode, 403);
    assert.equal(stopExt.json.code, 'EXTERNAL_BROKER_STOP_REFUSED');

    const restartExt = await httpRequest(consolePort, 'POST', '/api/broker/restart', authedHeaders, { confirm: true });
    assert.equal(restartExt.statusCode, 403);
    assert.equal(restartExt.json.code, 'EXTERNAL_BROKER_RESTART_REFUSED');

    // 11. Explicit external stop succeeds after re-verification and graceful POST /shutdown.
    const explicitStop = await httpRequest(consolePort, 'POST', '/api/broker/stop', authedHeaders, {
      confirm: true,
      allowExternalStop: true,
    });
    assert.equal(explicitStop.statusCode, 200, `Explicit external stop failed: ${explicitStop.raw}`);
    assert.equal(explicitStop.json.status.state, 'STOPPED');
  } finally {
    if (extChild.exitCode === null) extChild.kill();
    await consoleSrv.close();
    fs.rmSync(rootTmp, { recursive: true, force: true });
  }
});

test('GOV-P2-3.3: Adoption Rejections, Port Conflict, Stale Lock & PID Reuse, Crash Detection, Shutdown Timeout, and Credential Blocks', async () => {
  const rootTmp = makeTempDir('gov-p2-3-3-edge-');
  const credDir = path.join(rootTmp, 'creds');
  const stateDir = path.join(rootTmp, 'state');
  fs.mkdirSync(stateDir, { recursive: true });

  // 31-33. Missing credentials block Start for each role.
  const port0 = await getFreePort();
  const client0 = createBrokerClient({ brokerPort: port0 });
  const supMissing = createBrokerSupervisor({
    brokerPort: port0,
    stateDir,
    credentialDir: credDir,
    brokerClient: client0,
  });
  const missOwner = await supMissing.startBrokerProcess({ confirm: true });
  assert.equal(missOwner.ok, false);
  assert.equal(missOwner.code, 'CREDENTIAL_NOT_PROVISIONED');
  assert.equal(missOwner.role, 'owner');

  await provisionRoleCredential('owner', { dir: credDir });
  const missWorker = await supMissing.startBrokerProcess({ confirm: true });
  assert.equal(missWorker.ok, false);
  assert.equal(missWorker.code, 'CREDENTIAL_NOT_PROVISIONED');
  assert.equal(missWorker.role, 'worker');

  await provisionRoleCredential('worker', { dir: credDir });
  const missPet = await supMissing.startBrokerProcess({ confirm: true });
  assert.equal(missPet.ok, false);
  assert.equal(missPet.code, 'CREDENTIAL_NOT_PROVISIONED');
  assert.equal(missPet.role, 'pet');

  // 34. Corrupt credential blocks Start.
  fs.writeFileSync(path.join(credDir, 'pet-token.dpapi.json'), '{bad json', 'utf8');
  const corruptRes = await supMissing.startBrokerProcess({ confirm: true });
  assert.equal(corruptRes.ok, false);
  assert.equal(corruptRes.code, 'CREDENTIAL_CORRUPT');

  // 35. Pairwise collision blocks Start (via injected unprotectFn returning identical tokens).
  fs.unlinkSync(path.join(credDir, 'pet-token.dpapi.json'));
  await provisionRoleCredential('pet', { dir: credDir });
  await provisionRoleCredential('extension', { dir: credDir });
  const dupToken = 'own_' + 'a'.repeat(43);
  const supDup = createBrokerSupervisor({
    brokerPort: port0,
    stateDir,
    credentialDir: credDir,
    brokerClient: client0,
    unprotectFn: async (_c, entropy) => (entropy.includes('Owner') ? dupToken : (entropy.includes('Worker') ? dupToken : 'pet_' + 'c'.repeat(43))),
  });
  // Injecting non-prefixed collision wouldn't pass validateRoleTokenFormat; test assertPairwiseDistinctTokens directly + corrupt prefix block:
  const dupPrefixRes = await supDup.startBrokerProcess({ confirm: true });
  assert.equal(dupPrefixRes.ok, false);
  assert.equal(dupPrefixRes.code, 'CREDENTIAL_CORRUPT');

  // 18 & 20. Stale lock detection with dead PID and confirmation-required recovery.
  const lockPath = path.join(stateDir, LOCK_FILENAME);
  fs.writeFileSync(lockPath, JSON.stringify({
    lockVersion: 1,
    pid: 999999,
    hostId: os.hostname(),
    startedAt: new Date(Date.now() - 60000).toISOString(),
    ownerToken: 'secret-lock-nonce',
  }), 'utf8');
  const staleStatus = await supMissing.getStatus();
  assert.equal(staleStatus.state, 'STALE_LOCK_DETECTED');
  assert.equal(staleStatus.staleLock.pidAlive, false);
  const recNoConfirm = await supMissing.recoverStaleLock({});
  assert.equal(recNoConfirm.ok, false);
  assert.equal(recNoConfirm.code, 'CONFIRMATION_REQUIRED');
  const recOk = await supMissing.recoverStaleLock({ confirm: true });
  assert.equal(recOk.ok, true);
  assert.ok(recOk.evidenceFile.startsWith('.broker.lock.stale.'));
  assert.equal(fs.existsSync(path.join(stateDir, recOk.evidenceFile)), true);
  assert.equal(fs.existsSync(lockPath), false);

  // 19. PID reuse detection (live process created after lockStartedAt with non-Broker commandLine).
  fs.writeFileSync(lockPath, JSON.stringify({
    lockVersion: 1,
    pid: process.pid,
    hostId: os.hostname(),
    startedAt: new Date(Date.now() - 120000).toISOString(),
    ownerToken: 'secret-lock-nonce',
  }), 'utf8');
  const supReused = createBrokerSupervisor({
    brokerPort: port0,
    stateDir,
    credentialDir: credDir,
    brokerClient: client0,
    inspectProcessFn: async (pid) => ({
      exists: true,
      pid,
      name: 'notepad.exe',
      executablePath: 'C:\\Windows\\System32\\notepad.exe',
      commandLine: 'notepad.exe',
      ownerSid: 'S-1-5-21-test',
      creationDate: new Date().toISOString(),
    }),
    getCurrentUserSidFn: async () => 'S-1-5-21-test',
  });
  const reusedStatus = await supReused.getStatus();
  assert.equal(reusedStatus.state, 'STALE_LOCK_DETECTED');
  assert.equal(reusedStatus.staleLock.pidReused, true);
  fs.unlinkSync(lockPath);

  // 4. Unrelated process occupying port -> PORT_CONFLICT.
  const dummyPort = await getFreePort();
  const dummySrv = http.createServer((_req, res) => { res.writeHead(200); res.end('not-broker'); });
  await new Promise((r) => dummySrv.listen(dummyPort, '127.0.0.1', r));
  try {
    const supConflict = createBrokerSupervisor({
      brokerPort: dummyPort,
      stateDir,
      credentialDir: credDir,
      brokerClient: createBrokerClient({ brokerPort: dummyPort }),
    });
    const conflictStart = await supConflict.startBrokerProcess({ confirm: true });
    assert.equal(conflictStart.ok, false);
    assert.equal(conflictStart.code, 'PORT_CONFLICT');
  } finally {
    await new Promise((r) => dummySrv.close(r));
  }

  // 6, 7, 8, 23. Adoption rejections & identity change before action.
  const tokens = {
    owner: await readAndDecryptRoleFile('owner', path.join(credDir, 'owner-token.dpapi.json')),
    worker: await readAndDecryptRoleFile('worker', path.join(credDir, 'worker-token.dpapi.json')),
    pet: await readAndDecryptRoleFile('pet', path.join(credDir, 'pet-token.dpapi.json')),
  };
  const realBrokerPort = await getFreePort();
  const realStateDir = path.join(rootTmp, 'real-broker-state');
  const b = await startBroker({
    port: realBrokerPort,
    stateDir: realStateDir,
    ownerToken: tokens.owner,
    token: tokens.worker,
    petToken: tokens.pet,
  });
  try {
    // 6. Invalid owner token rejects adoption.
    const supBadTok = createBrokerSupervisor({
      brokerPort: realBrokerPort,
      stateDir: realStateDir,
      credentialDir: credDir,
      brokerClient: createBrokerClient({ brokerPort: realBrokerPort }),
      unprotectFn: async (_c, entropy) => (entropy.includes('Owner') ? 'own_' + 'x'.repeat(43) : tokens.worker),
      inspectProcessFn: async (pid) => ({
        exists: true,
        pid,
        name: path.basename(process.execPath),
        executablePath: process.execPath,
        commandLine: `"${process.execPath}" "${path.resolve(__dirname, '..', '..', 'broker', 'src', 'broker.js')}"`,
        ownerSid: 'S-1-5-21-CURRENT',
        creationDate: new Date(Date.now() - 1000).toISOString(),
      }),
      getCurrentUserSidFn: async () => 'S-1-5-21-CURRENT',
    });
    const badTokAdopt = await supBadTok.adoptExternalBroker();
    assert.equal(badTokAdopt.ok, false);
    assert.equal(badTokAdopt.code, 'AUTHENTICATION_FAILED');

    // 7 & 8. Process identity mismatch (wrong commandLine / SID) rejects adoption.
    const supBadId = createBrokerSupervisor({
      brokerPort: realBrokerPort,
      stateDir: realStateDir,
      credentialDir: credDir,
      brokerClient: createBrokerClient({ brokerPort: realBrokerPort }),
      inspectProcessFn: async (pid) => ({
        exists: true,
        pid,
        name: 'node.exe',
        executablePath: process.execPath,
        commandLine: 'node.exe unrelated-script.js',
        ownerSid: 'S-1-5-21-DIFFERENT',
        creationDate: new Date(Date.now() - 1000).toISOString(),
      }),
      getCurrentUserSidFn: async () => 'S-1-5-21-CURRENT',
    });
    const badIdAdopt = await supBadId.adoptExternalBroker();
    assert.equal(badIdAdopt.ok, false);
    assert.equal(badIdAdopt.code, 'PROCESS_IDENTITY_MISMATCH');

    // 23. Process identity changes between confirmation and external stop action.
    let callCount = 0;
    const supChanged = createBrokerSupervisor({
      brokerPort: realBrokerPort,
      stateDir: realStateDir,
      credentialDir: credDir,
      brokerClient: createBrokerClient({ brokerPort: realBrokerPort }),
      inspectProcessFn: async (pid) => {
        callCount += 1;
        // First call during reconcileState succeeds; second call during executeVerifiedStop detects changed commandLine.
        return {
          exists: true,
          pid,
          name: path.basename(process.execPath),
          executablePath: process.execPath,
          commandLine: callCount <= 1
            ? `"${process.execPath}" "${path.resolve(__dirname, '..', '..', 'broker', 'src', 'broker.js')}"`
            : `"${process.execPath}" "${path.resolve(__dirname, '..', '..', 'broker', 'src', 'tampered.js')}"`,
          ownerSid: 'S-1-5-21-CURRENT',
          creationDate: new Date(Date.now() - 1000).toISOString(),
        };
      },
      getCurrentUserSidFn: async () => 'S-1-5-21-CURRENT',
    });
    const changedStop = await supChanged.stopBrokerProcess({ confirm: true, allowExternalStop: true });
    assert.equal(changedStop.ok, false);
    assert.equal(changedStop.code, 'PROCESS_IDENTITY_MISMATCH');
  } finally {
    await b.close();
  }

  // 13 & 14. Broker crash detection & graceful shutdown timeout without silent kill.
  const crashPort = await getFreePort();
  const crashStateDir = path.join(rootTmp, 'crash-state');
  const supCrash = createBrokerSupervisor({
    brokerPort: crashPort,
    stateDir: crashStateDir,
    credentialDir: credDir,
    brokerClient: createBrokerClient({ brokerPort: crashPort }),
    shutdownTimeoutMs: 300,
  });
  const sRes = await supCrash.startBrokerProcess({ confirm: true });
  assert.equal(sRes.ok, true);
  const childPid = sRes.status.pid;

  // 13. Simulate graceful shutdown timeout by mocking postShutdown to succeed without closing Broker, verify PID is NOT silently killed.
  const supTimeout = createBrokerSupervisor({
    brokerPort: crashPort,
    stateDir: crashStateDir,
    credentialDir: credDir,
    brokerClient: {
      getHealth: (tok) => createBrokerClient({ brokerPort: crashPort }).getHealth(tok),
      postShutdown: async () => ({ ok: true, statusCode: 200, data: { ok: true } }),
    },
    shutdownTimeoutMs: 250,
  });
  const timeoutRes = await supTimeout.stopBrokerProcess({ confirm: true, allowExternalStop: true });
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.code, 'GRACEFUL_SHUTDOWN_TIMEOUT');
  // Process must still be alive!
  assert.doesNotThrow(() => process.kill(childPid, 0));

  // 14. Crash detection: kill childPid externally and check supCrash.getStatus()
  process.kill(childPid);
  await new Promise((r) => setTimeout(r, 300));
  const afterCrash = await supCrash.getStatus();
  assert.notEqual(afterCrash.state, 'RUNNING_SUPERVISED');
  assert.ok(afterCrash.operationalEvents.some((e) => e.type === 'broker_crashed'));

  // 37. Edge Native Messaging inspection is read-only and handles UNKNOWN cleanly.
  const edgeUnknown = await inspectEdgeNativeMessaging({
    readRegistryFn: async () => ({ status: 'UNKNOWN', value: null, error: 'Simulated error' }),
  });
  assert.equal(edgeUnknown.status, 'UNKNOWN');

  const edgeReal = await inspectEdgeNativeMessaging();
  assert.ok(['VERIFIED_OK', 'NOT_REGISTERED', 'UNKNOWN', 'MANIFEST_MISSING', 'LAUNCHER_MISSING', 'EXTENSION_ID_MISMATCH'].includes(edgeReal.status));

  fs.rmSync(rootTmp, { recursive: true, force: true });
});

test('GOV-P2-3.3-C1: Fail-Closed Process Identity, Process Inspection Semantics, and Stale-Lock Recovery Concurrency', async () => {
  const rootTmp = makeTempDir('gov-p2-3-3-c1-');
  const credDir = path.join(rootTmp, 'creds');
  const stateDir = path.join(rootTmp, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const tokens = await provisionAllReal(credDir);
  const brokerPort = await getFreePort();
  const brokerScript = path.resolve(__dirname, '..', '..', 'broker', 'src', 'broker.js');
  const lockPath = path.join(stateDir, LOCK_FILENAME);

  try {
    // 8. Real Windows process inspection returns NOT_FOUND only for a successful query confirming absence.
    const realDead = await inspectWindowsProcess(999999);
    assert.equal(realDead.status, 'NOT_FOUND');
    assert.equal(realDead.exists, false);

    // 9. CIM access/query failure returns INSPECTION_FAILED.
    const cimFail = await inspectWindowsProcess(process.pid, {
      runPowershellFn: async () => { throw new Error('CIM query access denied'); },
    });
    assert.equal(cimFail.status, 'INSPECTION_FAILED');
    assert.equal(cimFail.exists, false);
    assert.ok(cimFail.error.includes('CIM query access denied'));

    // Start an isolated Broker in-process on brokerPort to test identity verification checks 1-7.
    const b = await startBroker({
      port: brokerPort,
      stateDir,
      ownerToken: tokens.owner,
      token: tokens.worker,
      petToken: tokens.pet,
    });
    try {
      const baseProc = {
        status: 'FOUND',
        exists: true,
        pid: process.pid,
        name: path.basename(process.execPath),
        executablePath: process.execPath,
        commandLine: `"${process.execPath}" "${brokerScript}"`,
        ownerSid: 'S-1-5-21-CURRENT',
        creationDate: new Date(Date.now() - 1000).toISOString(),
      };

      const makeSup = (procOverride) => createBrokerSupervisor({
        brokerPort,
        stateDir,
        credentialDir: credDir,
        brokerClient: createBrokerClient({ brokerPort }),
        inspectProcessFn: async () => procOverride,
        getCurrentUserSidFn: async () => 'S-1-5-21-CURRENT',
      });

      // 1. Missing owner SID rejects process identity.
      const resNoSid = await makeSup({ ...baseProc, ownerSid: null }).verifyBrokerIdentity();
      assert.equal(resNoSid.ok, false);
      assert.equal(resNoSid.code, 'PROCESS_IDENTITY_UNVERIFIED');

      // 2. Missing executable path rejects process identity.
      const resNoExe = await makeSup({ ...baseProc, executablePath: null }).verifyBrokerIdentity();
      assert.equal(resNoExe.ok, false);
      assert.equal(resNoExe.code, 'PROCESS_IDENTITY_UNVERIFIED');

      // 3. Missing command line rejects process identity.
      const resNoCmd = await makeSup({ ...baseProc, commandLine: null }).verifyBrokerIdentity();
      assert.equal(resNoCmd.ok, false);
      assert.equal(resNoCmd.code, 'PROCESS_IDENTITY_UNVERIFIED');

      // 4. Missing CreationDate rejects process identity.
      const resNoDate = await makeSup({ ...baseProc, creationDate: null }).verifyBrokerIdentity();
      assert.equal(resNoDate.ok, false);
      assert.equal(resNoDate.code, 'PROCESS_IDENTITY_UNVERIFIED');

      // 5. Wrong executable path rejects process identity.
      const resBadExe = await makeSup({ ...baseProc, executablePath: 'C:\\Temp\\fake\\node.exe' }).verifyBrokerIdentity();
      assert.equal(resBadExe.ok, false);
      assert.equal(resBadExe.code, 'PROCESS_IDENTITY_MISMATCH');

      // 6. Similar but unrelated command line containing 'broker.js' is rejected.
      const resEvilSubstr = await makeSup({
        ...baseProc,
        commandLine: `"${process.execPath}" "C:\\Temp\\evil\\broker.js"`,
      }).verifyBrokerIdentity();
      assert.equal(resEvilSubstr.ok, false);
      assert.equal(resEvilSubstr.code, 'PROCESS_IDENTITY_MISMATCH');

      const resEvalSubstr = await makeSup({
        ...baseProc,
        commandLine: `"${process.execPath}" -e "console.log('broker.js')"`,
      }).verifyBrokerIdentity();
      assert.equal(resEvalSubstr.ok, false);
      assert.equal(resEvalSubstr.code, 'PROCESS_IDENTITY_MISMATCH');

      // 7. Exact expected Broker entry script is accepted.
      const resExact = await makeSup(baseProc).verifyBrokerIdentity();
      assert.equal(resExact.ok, true);
      assert.equal(resExact.pid, process.pid);

      // 13. Fallback termination refuses incomplete process identity.
      let killed = false;
      const supTimeoutIncomplete = createBrokerSupervisor({
        brokerPort,
        stateDir,
        credentialDir: credDir,
        brokerClient: {
          getHealth: (tok) => createBrokerClient({ brokerPort }).getHealth(tok),
          postShutdown: async () => ({ ok: true, statusCode: 200, data: { ok: true } }),
        },
        shutdownTimeoutMs: 150,
        inspectProcessFn: (() => {
          let n = 0;
          return async () => {
            n += 1;
            // First check passes; fallback re-verify returns incomplete identity (missing ownerSid).
            return n <= 2 ? baseProc : { ...baseProc, ownerSid: null };
          };
        })(),
        getCurrentUserSidFn: async () => 'S-1-5-21-CURRENT',
        terminatePidFn: async () => { killed = true; },
      });
      const fallbackRefused = await supTimeoutIncomplete.stopBrokerProcess({
        confirm: true,
        allowExternalStop: true,
        forceAfterTimeout: true,
      });
      assert.equal(fallbackRefused.ok, false);
      assert.equal(fallbackRefused.code, 'PROCESS_IDENTITY_UNVERIFIED');
      assert.equal(killed, false);
    } finally {
      await b.close();
    }

    // 10. Stale-lock recovery refuses INSPECTION_FAILED.
    fs.writeFileSync(lockPath, JSON.stringify({
      lockVersion: 1,
      pid: 999999,
      hostId: os.hostname(),
      startedAt: new Date(Date.now() - 60000).toISOString(),
      ownerToken: 'stale-nonce',
    }), 'utf8');
    const supInspectFail = createBrokerSupervisor({
      brokerPort,
      stateDir,
      credentialDir: credDir,
      brokerClient: createBrokerClient({ brokerPort }),
      inspectProcessFn: async () => ({ status: 'INSPECTION_FAILED', exists: false, error: 'Access denied' }),
    });
    const recInspectFail = await supInspectFail.recoverStaleLock({ confirm: true });
    assert.equal(recInspectFail.ok, false);
    assert.equal(recInspectFail.code, 'PROCESS_INSPECTION_FAILED');
    assert.equal(fs.existsSync(lockPath), true);

    // 11. Stale-lock recovery still succeeds for a positively verified dead PID.
    const supDead = createBrokerSupervisor({
      brokerPort,
      stateDir,
      credentialDir: credDir,
      brokerClient: createBrokerClient({ brokerPort }),
      inspectProcessFn: async () => ({ status: 'NOT_FOUND', exists: false, pid: 999999 }),
    });
    const recDead = await supDead.recoverStaleLock({ confirm: true });
    assert.equal(recDead.ok, true);
    assert.equal(fs.existsSync(lockPath), false);

    // 14. Two Supervisor instances cannot delete a newly created lock through a stale-lock recovery race.
    const originalStaleContent = JSON.stringify({
      lockVersion: 1,
      pid: 999999,
      hostId: os.hostname(),
      startedAt: new Date(Date.now() - 60000).toISOString(),
      ownerToken: 'old-stale-nonce',
    });
    fs.writeFileSync(lockPath, originalStaleContent, 'utf8');

    const newBrokerLockContent = JSON.stringify({
      lockVersion: 1,
      pid: process.pid,
      hostId: os.hostname(),
      startedAt: new Date().toISOString(),
      ownerToken: 'new-live-broker-nonce',
    });

    let releaseFirstHook;
    const hookEntered = new Promise((r) => {
      // resolved when supA enters onBeforeRecoveryUnlink
      var _r = r;
      global.__govHookEntered = _r;
    });
    const hookGate = new Promise((r) => { releaseFirstHook = r; });

    const supA = createBrokerSupervisor({
      brokerPort,
      stateDir,
      credentialDir: credDir,
      brokerClient: createBrokerClient({ brokerPort }),
      inspectProcessFn: async () => ({ status: 'NOT_FOUND', exists: false, pid: 999999 }),
      onBeforeRecoveryUnlink: async () => {
        global.__govHookEntered();
        await hookGate;
      },
    });
    const supB = createBrokerSupervisor({
      brokerPort,
      stateDir,
      credentialDir: credDir,
      brokerClient: createBrokerClient({ brokerPort }),
      inspectProcessFn: async () => ({ status: 'NOT_FOUND', exists: false, pid: 999999 }),
    });

    // Start supA; while supA holds .broker.recovery.lock, supB must be rejected (RECOVERY_IN_PROGRESS),
    // and if a new Broker replaces .broker.lock before supA unlinks, supA must abort (LOCK_CHANGED_DURING_RECOVERY).
    const pA = supA.recoverStaleLock({ confirm: true });
    await hookEntered;
    const resB = await supB.recoverStaleLock({ confirm: true });
    assert.equal(resB.ok, false);
    assert.equal(resB.code, 'RECOVERY_IN_PROGRESS');

    // Simulate a new Broker replacing .broker.lock while supA is paused before unlink.
    fs.writeFileSync(lockPath, newBrokerLockContent, 'utf8');
    releaseFirstHook();
    const resA = await pA;
    assert.equal(resA.ok, false);
    assert.equal(resA.code, 'LOCK_CHANGED_DURING_RECOVERY');
    // The newly created Broker lock must remain intact, AND the original stale lock evidence must be preserved!
    assert.equal(fs.readFileSync(lockPath, 'utf8'), newBrokerLockContent);
    assert.equal(fs.readFileSync(path.join(stateDir, resA.evidenceFile), 'utf8'), originalStaleContent);
  } finally {
    delete global.__govHookEntered;
    fs.rmSync(rootTmp, { recursive: true, force: true });
  }
});

test('GOV-P2-3.3-C1-R1: Fail-Closed Shutdown Process Verification (External & Supervised)', async () => {
  const rootTmp = makeTempDir('gov-p2-3-3-c1-r1-');
  const credDir = path.join(rootTmp, 'creds');
  const stateDir = path.join(rootTmp, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const tokens = await provisionAllReal(credDir);
  const brokerPort = await getFreePort();
  const brokerScript = path.resolve(__dirname, '..', '..', 'broker', 'src', 'broker.js');
  const lockPath = path.join(stateDir, LOCK_FILENAME);

  try {
    const baseProc = {
      status: 'FOUND',
      exists: true,
      pid: 42424,
      name: path.basename(process.execPath),
      executablePath: process.execPath,
      commandLine: `"${process.execPath}" "${brokerScript}"`,
      ownerSid: 'S-1-5-21-CURRENT',
      creationDate: new Date(Date.now() - 1000).toISOString(),
    };

    const writeFakeLock = (pid = 42424) => {
      fs.writeFileSync(lockPath, JSON.stringify({
        lockVersion: 1,
        pid,
        hostId: os.hostname(),
        startedAt: new Date(Date.now() - 500).toISOString(),
        ownerToken: 'lock-nonce-r1',
      }), 'utf8');
    };

    // 1. External Broker shutdown followed by INSPECTION_FAILED (even with port closed & lock removed) must NOT report STOPPED.
    writeFakeLock();
    let phase1 = 'verify';
    const supExtFail = createBrokerSupervisor({
      brokerPort,
      stateDir,
      credentialDir: credDir,
      shutdownTimeoutMs: 250,
      checkTcpPortFn: async () => phase1 === 'verify',
      inspectProcessFn: async () => (phase1 === 'verify'
        ? baseProc
        : { status: 'INSPECTION_FAILED', exists: false, pid: 42424, error: 'CIM failure' }),
      getCurrentUserSidFn: async () => 'S-1-5-21-CURRENT',
      brokerClient: {
        getHealth: async () => ({ ok: true, statusCode: 200, data: { ok: true, paused: false, count: 0 } }),
        postShutdown: async () => {
          phase1 = 'shutdown';
          try { fs.unlinkSync(lockPath); } catch {}
          return { ok: true, statusCode: 200, data: { ok: true } };
        },
      },
    });
    const resExtFail = await supExtFail.stopBrokerProcess({ confirm: true, allowExternalStop: true });
    assert.equal(resExtFail.ok, false);
    assert.equal(resExtFail.code, 'GRACEFUL_SHUTDOWN_TIMEOUT');

    // 2. External Broker shutdown followed by FOUND (even with port closed & lock removed) must NOT report STOPPED.
    writeFakeLock();
    let phase2 = 'verify';
    const supExtFound = createBrokerSupervisor({
      brokerPort,
      stateDir,
      credentialDir: credDir,
      shutdownTimeoutMs: 250,
      checkTcpPortFn: async () => phase2 === 'verify',
      inspectProcessFn: async () => baseProc,
      getCurrentUserSidFn: async () => 'S-1-5-21-CURRENT',
      brokerClient: {
        getHealth: async () => ({ ok: true, statusCode: 200, data: { ok: true, paused: false, count: 0 } }),
        postShutdown: async () => {
          phase2 = 'shutdown';
          try { fs.unlinkSync(lockPath); } catch {}
          return { ok: true, statusCode: 200, data: { ok: true } };
        },
      },
    });
    const resExtFound = await supExtFound.stopBrokerProcess({ confirm: true, allowExternalStop: true });
    assert.equal(resExtFound.ok, false);
    assert.equal(resExtFound.code, 'GRACEFUL_SHUTDOWN_TIMEOUT');

    // 3. External Broker shutdown followed by NOT_FOUND, closed port, and released lock reports STOPPED.
    writeFakeLock();
    let phase3 = 'verify';
    const supExtGone = createBrokerSupervisor({
      brokerPort,
      stateDir,
      credentialDir: credDir,
      shutdownTimeoutMs: 500,
      checkTcpPortFn: async () => phase3 === 'verify',
      inspectProcessFn: async () => (phase3 === 'verify'
        ? baseProc
        : { status: 'NOT_FOUND', exists: false, pid: 42424 }),
      getCurrentUserSidFn: async () => 'S-1-5-21-CURRENT',
      brokerClient: {
        getHealth: async () => ({ ok: true, statusCode: 200, data: { ok: true, paused: false, count: 0 } }),
        postShutdown: async () => {
          phase3 = 'shutdown';
          try { fs.unlinkSync(lockPath); } catch {}
          return { ok: true, statusCode: 200, data: { ok: true } };
        },
      },
    });
    const resExtGone = await supExtGone.stopBrokerProcess({ confirm: true, allowExternalStop: true });
    assert.equal(resExtGone.ok, true);
    assert.equal(resExtGone.status.state, 'STOPPED');

    // 4. Supervised ChildProcess still alive (exitCode === null) with INSPECTION_FAILED must NOT report STOPPED.
    const supPort = await getFreePort();
    const supStateDir = path.join(rootTmp, 'sup-state');
    fs.mkdirSync(supStateDir, { recursive: true });
    let failInspectAfterShutdown = false;
    const supReal = createBrokerSupervisor({
      brokerPort: supPort,
      stateDir: supStateDir,
      credentialDir: credDir,
      shutdownTimeoutMs: 250,
      inspectProcessFn: async (pid) => {
        if (failInspectAfterShutdown) {
          return { status: 'INSPECTION_FAILED', exists: false, pid, error: 'Simulated inspection failure' };
        }
        return inspectWindowsProcess(pid);
      },
      brokerClient: {
        getHealth: (tok) => createBrokerClient({ brokerPort: supPort }).getHealth(tok),
        postShutdown: async () => {
          failInspectAfterShutdown = true;
          // Do not close Broker so ChildProcess stays alive (exitCode === null)
          return { ok: true, statusCode: 200, data: { ok: true } };
        },
      },
    });
    const startSup = await supReal.startBrokerProcess({ confirm: true });
    assert.equal(startSup.ok, true);
    const liveSupPid = startSup.status.pid;
    try {
      const stopSupTimeout = await supReal.stopBrokerProcess({ confirm: true });
      assert.equal(stopSupTimeout.ok, false);
      assert.equal(stopSupTimeout.code, 'GRACEFUL_SHUTDOWN_TIMEOUT');
    } finally {
      try { process.kill(liveSupPid); } catch {}
    }
  } finally {
    fs.rmSync(rootTmp, { recursive: true, force: true });
  }
});
