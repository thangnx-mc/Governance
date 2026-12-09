const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { startBroker } = require('../../broker/src/broker');
const { createOwnerConsoleServer } = require('../src/server');
const { inspectWindowsPipeSddl, createAuthManager } = require('../src/auth');
const { launchOwnerConsole, armLaunchUnlockOnPipe } = require('../bin/launch-owner-console');
const { inspectWindowsProcess, terminateProcessByPid } = require('../src/windows-inspect');

const trackedTestServerProcs = new Set();

function registerTestServerProc(proc) {
  if (proc && Number.isInteger(proc.pid) && proc.pid > 0) {
    trackedTestServerProcs.add(proc.pid);
    proc.once('exit', () => {
      trackedTestServerProcs.delete(proc.pid);
    });
  }
  return proc;
}

async function cleanupTestServerProc(proc) {
  if (!proc || !Number.isInteger(proc.pid) || proc.pid <= 0) return;
  const pid = proc.pid;
  try {
    if (proc.exitCode === null) {
      await terminateProcessByPid(pid);
    }
  } catch {}
  trackedTestServerProcs.delete(pid);
  if (process.platform === 'win32') {
    const check = await inspectWindowsProcess(pid);
    assert.equal(check.status, 'NOT_FOUND', `Spawned test server PID ${pid} must be NOT_FOUND after cleanup`);
  }
}

process.on('exit', () => {
  for (const pid of trackedTestServerProcs) {
    try { process.kill(pid, 'SIGKILL'); } catch {}
  }
});

function httpRequest(port, method, reqPath, headers = {}, bodyObj = undefined) {
  return new Promise((resolve, reject) => {
    const bodyBuf = bodyObj !== undefined ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
    const reqHeaders = {
      host: `127.0.0.1:${port}`,
      ...(bodyBuf ? { 'content-type': 'application/json', 'content-length': bodyBuf.length } : {}),
      ...headers,
    };
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: reqHeaders,
      },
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
      if (raw.includes('\n')) {
        sock.end();
      }
    });
    sock.on('end', () => {
      try { resolve(JSON.parse(raw.trim())); }
      catch (err) { reject(err); }
    });
    sock.on('error', reject);
  });
}

async function bootstrapSession(port, pipePath) {
  const resPipe = await readBootstrapFromPipe(pipePath);
  assert.equal(resPipe.ok, true, `Expected ok from pipe, got ${JSON.stringify(resPipe)}`);
  const { code } = resPipe;
  const res = await httpRequest(
    port,
    'POST',
    '/api/auth/bootstrap',
    { origin: `http://127.0.0.1:${port}` },
    { code }
  );
  assert.equal(res.statusCode, 200);
  const setCookie = Array.isArray(res.headers['set-cookie'])
    ? res.headers['set-cookie'][0]
    : res.headers['set-cookie'];
  assert.ok(setCookie, 'Set-Cookie header must be present');
  const cookie = setCookie.split(';')[0];
  return { cookie, csrfToken: res.json.csrfToken, setCookie, code };
}

function brokerPost(port, token, reqPath, body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method: 'POST',
        headers: {
          host: `127.0.0.1:${port}`,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'content-length': data.length,
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ statusCode: res.statusCode, json: JSON.parse(raw) }));
      }
    );
    req.on('error', reject);
    req.end(data);
  });
}

async function getFreePort() {
  const srv = http.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const p = srv.address().port;
  await new Promise((r) => srv.close(r));
  return p;
}

test('Owner Console integrates with real Broker, sanitizes secrets, and enforces local security', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-broker-'));
  const ownerToken = 'owner-test-token-123456';
  const workerToken = 'worker-test-token-654321';
  const secretVal = 'whsec_test_0102030405060708090a0b0c0d0e0f10';
  const brokerPort = await getFreePort();

  const broker = await startBroker({
    port: brokerPort,
    stateDir: tmpDir,
    ownerToken,
    token: workerToken,
    autoDispatchWebhooks: false,
  });

  const consoleApp = createOwnerConsoleServer({
    port: 0,
    brokerPort: broker.port,
    ownerToken,
    staleThresholdMs: 10000,
  });
  const consoleInfo = await consoleApp.start();

  try {
    const tRes = await brokerPost(broker.port, ownerToken, '/tasks', {
      idempotencyKey: 'oc-idem-1',
      requestId: 'oc-req-1',
      summary: 'Inspect Owner Console integration',
    });
    assert.equal(tRes.statusCode, 201);

    const sRes = await brokerPost(broker.port, ownerToken, '/subscriptions', {
      consumerId: 'chatgpt-oc-test',
      callbackUrl: 'https://example.invalid/mcp/callback',
      secret: secretVal,
    });
    assert.equal(sRes.statusCode, 201);

    // 1. Static HTML & CSP & zero secret leakage; unauthenticated /api/* rejected (401)
    const htmlRes = await httpRequest(consoleInfo.port, 'GET', '/');
    assert.equal(htmlRes.statusCode, 200);
    assert.match(htmlRes.headers['content-security-policy'], /default-src 'self'/);
    assert.equal(htmlRes.raw.includes(ownerToken), false);

    const unauthOv = await httpRequest(consoleInfo.port, 'GET', '/api/overview');
    assert.equal(unauthOv.statusCode, 401);

    const sess = await bootstrapSession(consoleInfo.port, consoleInfo.bootstrapPipePath);
    const authHdr = { cookie: sess.cookie };

    // 2. Dashboard (/api/overview)
    const ov = await httpRequest(consoleInfo.port, 'GET', '/api/overview', authHdr);
    assert.equal(ov.statusCode, 200);
    assert.equal(ov.json.brokerLayers.processAlive, 'REACHABLE_LISTENER');
    assert.equal(ov.json.brokerLayers.serviceResponding, true);
    assert.equal(ov.json.brokerLayers.protocolHandshake, true);
    assert.equal(ov.json.brokerLayers.requestSucceeded, true);
    assert.equal(ov.json.brokerHealth.ok, true);
    assert.equal(ov.json.brokerHealth.taskCount, 1);
    assert.equal(ov.json.agentLoop.status, 'UNKNOWN');
    assert.ok(ov.json.lastSuccessfulCommunicationAt);
    assert.equal(ov.json.missingInterfaces.length, 3);

    // 3. Connections (/api/connections)
    const conn = await httpRequest(consoleInfo.port, 'GET', '/api/connections', authHdr);
    assert.equal(conn.statusCode, 200);
    assert.equal(conn.raw.includes(secretVal), false);
    assert.equal(conn.raw.includes(ownerToken), false);
    const subConn = conn.json.connections.find((c) => c.component.includes('chatgpt-oc-test'));
    assert.ok(subConn);
    assert.equal(subConn.verifiedState, 'ACTIVE');
    const mcpConn = conn.json.connections.find((c) => c.component.includes('broker-mcp.js'));
    assert.equal(mcpConn.verifiedState, 'UNKNOWN');

    // 4. Task Monitor (/api/tasks)
    const tasks = await httpRequest(consoleInfo.port, 'GET', '/api/tasks', authHdr);
    assert.equal(tasks.statusCode, 200);
    assert.equal(tasks.json.ok, true);
    assert.equal(tasks.json.tasks.length, 1);
    assert.equal(tasks.json.tasks[0].id, tRes.json.task.id);
    assert.equal(tasks.json.tasks[0].state, 'AWAITING_APPROVAL');

    // 5. Event Timeline (/api/events)
    const events = await httpRequest(consoleInfo.port, 'GET', '/api/events', authHdr);
    assert.equal(events.statusCode, 200);
    assert.equal(events.json.ok, true);
    assert.ok(events.json.events.length >= 1);
    assert.equal(events.raw.includes(secretVal), false);
    assert.equal(events.raw.includes(ownerToken), false);

    // 6. Diagnostics (POST /api/diagnostics/run)
    const diag = await httpRequest(consoleInfo.port, 'POST', '/api/diagnostics/run', {
      origin: `http://127.0.0.1:${consoleInfo.port}`,
      cookie: sess.cookie,
      'x-governance-csrf': sess.csrfToken,
    }, {});
    assert.equal(diag.statusCode, 200);
    const byId = Object.fromEntries(diag.json.checks.map((c) => [c.id, c]));
    assert.equal(byId.broker_health.status, 'PASS');
    assert.equal(byId.broker_tasks.status, 'PASS');
    assert.equal(byId.broker_connections.status, 'PASS');
    assert.equal(byId.agentloop_health.status, 'UNKNOWN');
    assert.equal(byId.agentloop_health.supported, false);

    // 7. Security: Host & Origin restrictions
    const badHost = await httpRequest(consoleInfo.port, 'GET', '/api/overview', { host: 'evil.example:5762' });
    assert.equal(badHost.statusCode, 403);
    const badOrigin = await httpRequest(consoleInfo.port, 'POST', '/api/diagnostics/run', { origin: 'http://evil.example' });
    assert.equal(badOrigin.statusCode, 403);
  } finally {
    await consoleInfo.close();
    await broker.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Owner Console handles unavailable Broker, stale data, auth error, and timeout cleanly', async () => {
  const deadPort = await getFreePort();
  const brokerPort = await getFreePort();

  // 1. Test 401 auth error against a live Broker distinguishing serviceResponding vs requestSucceeded
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-auth-'));
  const broker = await startBroker({
    port: brokerPort,
    stateDir: tmpDir,
    ownerToken: 'real-owner-token',
    token: 'real-worker-token',
    autoDispatchWebhooks: false,
  });

  const consoleAuthErr = createOwnerConsoleServer({
    port: 0,
    brokerPort: broker.port,
    ownerToken: 'wrong-token',
  });
  const authInfo = await consoleAuthErr.start();
  try {
    const sess = await bootstrapSession(authInfo.port, authInfo.bootstrapPipePath);
    const ov = await httpRequest(authInfo.port, 'GET', '/api/overview', { cookie: sess.cookie });
    assert.equal(ov.statusCode, 200);
    assert.equal(ov.json.brokerLayers.processAlive, 'REACHABLE_LISTENER');
    assert.equal(ov.json.brokerLayers.serviceResponding, true);
    assert.equal(ov.json.brokerLayers.requestSucceeded, false);
    assert.equal(ov.json.components[0].state, 'ERROR');
  } finally {
    await authInfo.close();
    await broker.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2. Test stale cache after Broker becomes unavailable
  const staleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-stale-'));
  const stalePort = await getFreePort();
  const staleBroker = await startBroker({
    port: stalePort,
    stateDir: staleDir,
    ownerToken: 'stale-owner-token',
    token: 'stale-worker-token',
    autoDispatchWebhooks: false,
  });
  await brokerPost(stalePort, 'stale-owner-token', '/tasks', {
    idempotencyKey: 'stale-1',
    requestId: 'stale-req-1',
    summary: 'Task before Broker stops',
  });
  const consoleStale = createOwnerConsoleServer({
    port: 0,
    brokerPort: stalePort,
    ownerToken: 'stale-owner-token',
    staleThresholdMs: 10,
  });
  const staleInfo = await consoleStale.start();
  try {
    const sess = await bootstrapSession(staleInfo.port, staleInfo.bootstrapPipePath);
    const hdr = { cookie: sess.cookie };
    const first = await httpRequest(staleInfo.port, 'GET', '/api/overview', hdr);
    assert.equal(first.json.brokerLayers.requestSucceeded, true);
    assert.ok(first.json.lastSuccessfulCommunicationAt);

    await staleBroker.close();
    await new Promise((r) => setTimeout(r, 25));

    const ovAfter = await httpRequest(staleInfo.port, 'GET', '/api/overview', hdr);
    assert.equal(ovAfter.json.brokerLayers.processAlive, 'UNREACHABLE');
    assert.equal(ovAfter.json.stale.isStale, true);
    assert.ok(ovAfter.json.lastSuccessfulCommunicationAt);
    assert.ok(ovAfter.json.warnings.some((w) => /stale/i.test(w)));

    const tasksAfter = await httpRequest(staleInfo.port, 'GET', '/api/tasks', hdr);
    assert.equal(tasksAfter.json.ok, false);
    assert.equal(tasksAfter.json.stale.isStale, true);
    assert.equal(tasksAfter.json.tasks.length, 1);
  } finally {
    await staleInfo.close();
    fs.rmSync(staleDir, { recursive: true, force: true });
  }

  // 3. Test cold unavailable Broker
  const consoleUnavail = createOwnerConsoleServer({
    port: 0,
    brokerPort: deadPort,
    ownerToken: 'x',
    staleThresholdMs: 0,
  });
  const unavailInfo = await consoleUnavail.start();
  try {
    const sess = await bootstrapSession(unavailInfo.port, unavailInfo.bootstrapPipePath);
    const hdr = { cookie: sess.cookie };
    const ov = await httpRequest(unavailInfo.port, 'GET', '/api/overview', hdr);
    assert.equal(ov.statusCode, 200);
    assert.equal(ov.json.brokerLayers.processAlive, 'UNREACHABLE');
    assert.equal(ov.json.brokerLayers.serviceResponding, false);
    assert.equal(ov.json.brokerLayers.protocolHandshake, false);
    assert.equal(ov.json.brokerLayers.requestSucceeded, false);
    assert.ok(ov.json.lastError);

    const tasks = await httpRequest(unavailInfo.port, 'GET', '/api/tasks', hdr);
    assert.equal(tasks.statusCode, 200);
    assert.equal(tasks.json.ok, false);
    assert.deepEqual(tasks.json.tasks, []);
  } finally {
    await unavailInfo.close();
  }

  // 4. Test Broker timeout (ETIMEDOUT)
  const hangServer = http.createServer(() => {
    // Intentionally never respond
  });
  await new Promise((r) => hangServer.listen(0, '127.0.0.1', r));
  const hangPort = hangServer.address().port;
  const consoleTimeout = createOwnerConsoleServer({
    port: 0,
    brokerPort: hangPort,
    ownerToken: 'x',
    timeoutMs: 120,
  });
  const toInfo = await consoleTimeout.start();
  try {
    const sess = await bootstrapSession(toInfo.port, toInfo.bootstrapPipePath);
    const ov = await httpRequest(toInfo.port, 'GET', '/api/overview', { cookie: sess.cookie });
    assert.equal(ov.statusCode, 200);
    assert.equal(ov.json.brokerLayers.processAlive, 'UNREACHABLE');
    assert.match(ov.json.lastError, /timed out/i);
  } finally {
    await toInfo.close();
    hangServer.closeAllConnections();
    await new Promise((r) => hangServer.close(r));
  }
});

test('Owner Console recovers from CURSOR_EXPIRED against real Broker and preserves cache on failed recovery', async () => {
  // 1. Real Broker with pruned prefix (oldestAvailableSeq=51, lastCommittedSeq=53)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-cursor-real-'));
  const brokerPort = await getFreePort();
  const ownerToken = 'cursor-owner-token';
  const workerToken = 'cursor-worker-token';
  const prunedEvents = [51, 52, 53].map((seq) => ({
    schemaVersion: 1,
    seq,
    eventId: `evt-${seq}-01020304`,
    eventKind: 'non_task',
    eventType: 'broker.resumed',
    taskId: null,
    executionGen: null,
    objectId: 'broker',
    timestamp: `2026-12-06T00:00:0${seq - 50}.000Z`,
    attentionRel: { role: 'none', attentionId: null },
    severity: 'info',
    payload: { paused: false, seq },
  }));
  fs.writeFileSync(
    path.join(tmpDir, 'tasks.json'),
    JSON.stringify({
      schemaVersion: 2,
      paused: false,
      lastCommittedSeq: 53,
      oldestAvailableSeq: 51,
      tasks: [],
      events: prunedEvents,
      ownerAttention: [],
    }, null, 2) + '\n',
    'utf8'
  );

  const broker = await startBroker({
    port: brokerPort,
    stateDir: tmpDir,
    ownerToken,
    token: workerToken,
    autoDispatchWebhooks: false,
  });
  const consoleApp = createOwnerConsoleServer({
    port: 0,
    brokerPort,
    ownerToken,
  });
  const consoleInfo = await consoleApp.start();
  try {
    const sess = await bootstrapSession(consoleInfo.port, consoleInfo.bootstrapPipePath);
    const res = await httpRequest(consoleInfo.port, 'GET', '/api/events', { cookie: sess.cookie });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.resyncRequired, false);
    assert.equal(res.json.recoveredFromCursorExpired, true);
    assert.equal(res.json.recoveredSinceSeq, 50);
    assert.equal(res.json.cursorRecoveryState, 'RECOVERED');
    assert.deepEqual(res.json.events.map((e) => e.seq), [53, 52, 51]);
  } finally {
    await consoleInfo.close();
    await broker.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2. Failed recovery preserves previously cached events and reports CURSOR_EXPIRED explicitly
  let mode = 'normal';
  const requestedPaths = [];
  const mockBroker = http.createServer((req, res) => {
    requestedPaths.push(req.url);
    res.setHeader('content-type', 'application/json');
    if (mode === 'normal') {
      res.end(JSON.stringify({
        resyncRequired: false,
        oldestAvailableSeq: 1,
        highWatermarkSeq: 10,
        events: [{
          seq: 10,
          eventId: 'evt-10-01020304',
          eventKind: 'non_task',
          eventType: 'broker.resumed',
          timestamp: '2026-12-06T00:00:10.000Z',
          payload: { ok: true },
        }],
      }));
      return;
    }
    if (req.url.includes('sinceSeq=0')) {
      res.end(JSON.stringify({
        resyncRequired: true,
        reason: 'CURSOR_EXPIRED',
        oldestAvailableSeq: 42,
        highWatermarkSeq: 45,
      }));
      return;
    }
    res.statusCode = 503;
    res.end(JSON.stringify({ error: 'Broker temporarily unavailable during resync' }));
  });
  await new Promise((r) => mockBroker.listen(0, '127.0.0.1', r));
  const mockPort = mockBroker.address().port;

  const consoleFail = createOwnerConsoleServer({
    port: 0,
    brokerPort: mockPort,
    ownerToken: 'mock-token',
    staleThresholdMs: 0,
  });
  const failInfo = await consoleFail.start();
  try {
    const sess = await bootstrapSession(failInfo.port, failInfo.bootstrapPipePath);
    const hdr = { cookie: sess.cookie };
    const first = await httpRequest(failInfo.port, 'GET', '/api/events', hdr);
    assert.equal(first.json.ok, true);
    assert.equal(first.json.cursorRecoveryState, 'NONE');
    assert.deepEqual(first.json.events.map((e) => e.seq), [10]);

    mode = 'expire_and_fail_retry';
    await new Promise((r) => setTimeout(r, 15));
    const failed = await httpRequest(failInfo.port, 'GET', '/api/events', hdr);
    assert.equal(failed.statusCode, 200);
    assert.equal(failed.json.ok, false);
    assert.equal(failed.json.resyncRequired, true);
    assert.equal(failed.json.cursorRecoveryState, 'RECOVERY_FAILED');
    assert.equal(failed.json.reason, 'CURSOR_EXPIRED');
    assert.equal(failed.json.oldestAvailableSeq, 42);
    assert.equal(failed.json.stale.isStale, true);
    assert.match(failed.json.error, /503|unavailable/i);
    assert.deepEqual(failed.json.events.map((e) => e.seq), [10]);
    assert.ok(requestedPaths.some((p) => p.includes('sinceSeq=41')));
  } finally {
    await failInfo.close();
    mockBroker.closeAllConnections();
    await new Promise((r) => mockBroker.close(r));
  }
});

test('GOV-P2-3.1: Named Pipe bootstrap, session auth, CSRF, origin, replay, expiry, logout, and rate limiting', async () => {
  let fakeNow = 1_700_000_000_000;
  const deadPort = await getFreePort();
  const app = createOwnerConsoleServer({
    port: 0,
    brokerPort: deadPort,
    ownerToken: 'test-owner-tok',
    nowFn: () => fakeNow,
    bootstrapTtlMs: 60_000,
    sessionTtlMs: 120_000,
    maxBootstrapAttempts: 3,
    rateLimitMax: 6,
    rateLimitWindowMs: 60_000,
  });
  const info = await app.start();
  const validOrigin = `http://127.0.0.1:${info.port}`;

  try {
    // 1. Unauthenticated /api/* requests fail closed (401)
    for (const p of ['/api/session', '/api/overview', '/api/connections', '/api/tasks', '/api/events']) {
      const r = await httpRequest(info.port, 'GET', p);
      assert.equal(r.statusCode, 401, `${p} must reject unauthenticated GET`);
    }
    const unauthDiag = await httpRequest(info.port, 'POST', '/api/diagnostics/run', { origin: validOrigin }, {});
    assert.equal(unauthDiag.statusCode, 401);

    // 2. Bootstrap rejects GET, URL query strings, missing Origin, and unexpected Origin
    const getBoot = await httpRequest(info.port, 'GET', '/api/auth/bootstrap');
    assert.equal(getBoot.statusCode, 405);
    const queryBoot = await httpRequest(info.port, 'POST', '/api/auth/bootstrap?code=leak', { origin: validOrigin }, { code: 'x' });
    assert.equal(queryBoot.statusCode, 400);
    const noOrigBoot = await httpRequest(info.port, 'POST', '/api/auth/bootstrap', {}, { code: 'x' });
    assert.equal(noOrigBoot.statusCode, 403);
    const badOrigBoot = await httpRequest(info.port, 'POST', '/api/auth/bootstrap', { origin: 'http://evil.example' }, { code: 'x' });
    assert.equal(badOrigBoot.statusCode, 403);

    // 3. Invalid bootstrap code -> uniform generic 401; 3 failed attempts invalidate code
    const pipe1 = await readBootstrapFromPipe(info.bootstrapPipePath);
    assert.ok(pipe1.code && pipe1.code.length >= 16);
    for (let i = 0; i < 3; i += 1) {
      const bad = await httpRequest(info.port, 'POST', '/api/auth/bootstrap', { origin: validOrigin }, { code: `wrong-${i}` });
      assert.equal(bad.statusCode, 401);
      assert.equal(bad.json.error, 'Invalid or expired bootstrap code.');
    }
    // 4th attempt with the actual issued code must fail because 3-attempt limit purged it
    const exhausted = await httpRequest(info.port, 'POST', '/api/auth/bootstrap', { origin: validOrigin }, { code: pipe1.code });
    assert.equal(exhausted.statusCode, 401);

    // 4. Expired bootstrap code -> 401
    const pipeExp = await readBootstrapFromPipe(info.bootstrapPipePath);
    fakeNow += 61_000;
    const expRes = await httpRequest(info.port, 'POST', '/api/auth/bootstrap', { origin: validOrigin }, { code: pipeExp.code });
    assert.equal(expRes.statusCode, 401);
    assert.equal(expRes.json.error, 'Invalid or expired bootstrap code.');

    // Advance window so rate limit resets cleanly for happy-path & replay checks
    fakeNow += 61_000;

    // 5. Bootstrap success via Named Pipe -> HttpOnly; SameSite=Strict cookie + csrfToken; replay rejected
    const sess = await bootstrapSession(info.port, info.bootstrapPipePath);
    assert.match(sess.setCookie, /HttpOnly/i);
    assert.match(sess.setCookie, /SameSite=Strict/i);
    assert.match(sess.setCookie, /Path=\//i);
    assert.ok(sess.csrfToken);

    const replayRes = await httpRequest(info.port, 'POST', '/api/auth/bootstrap', { origin: validOrigin }, { code: sess.code });
    assert.equal(replayRes.statusCode, 401);

    // 6. Valid session accesses /api/session & read-only endpoints; tampered cookie fails closed
    const sessGet = await httpRequest(info.port, 'GET', '/api/session', { cookie: sess.cookie });
    assert.equal(sessGet.statusCode, 200);
    assert.equal(sessGet.json.authenticated, true);
    assert.equal(sessGet.json.csrfToken, sess.csrfToken);

    const tampered = await httpRequest(info.port, 'GET', '/api/overview', { cookie: `${sess.cookie}0` });
    assert.equal(tampered.statusCode, 401);

    // 7. Missing/invalid CSRF token & missing Origin rejected on mutations
    const noCsrf = await httpRequest(info.port, 'POST', '/api/diagnostics/run', { origin: validOrigin, cookie: sess.cookie }, {});
    assert.equal(noCsrf.statusCode, 403);
    const badCsrf = await httpRequest(info.port, 'POST', '/api/diagnostics/run', {
      origin: validOrigin,
      cookie: sess.cookie,
      'x-governance-csrf': 'invalid-csrf-token',
    }, {});
    assert.equal(badCsrf.statusCode, 403);
    const noOrigMut = await httpRequest(info.port, 'POST', '/api/diagnostics/run', {
      cookie: sess.cookie,
      'x-governance-csrf': sess.csrfToken,
    }, {});
    assert.equal(noOrigMut.statusCode, 403);

    // 8. Logout invalidates session and clears cookie
    const logoutRes = await httpRequest(info.port, 'POST', '/api/auth/logout', {
      origin: validOrigin,
      cookie: sess.cookie,
      'x-governance-csrf': sess.csrfToken,
    }, {});
    assert.equal(logoutRes.statusCode, 200);
    const clearCookie = Array.isArray(logoutRes.headers['set-cookie'])
      ? logoutRes.headers['set-cookie'][0]
      : logoutRes.headers['set-cookie'];
    assert.match(clearCookie, /Max-Age=0/i);
    const afterLogout = await httpRequest(info.port, 'GET', '/api/overview', { cookie: sess.cookie });
    assert.equal(afterLogout.statusCode, 401);

    // 9. Session expiration -> 401
    fakeNow += 61_000;
    const sess2 = await bootstrapSession(info.port, info.bootstrapPipePath);
    fakeNow += 121_000;
    const afterExpiry = await httpRequest(info.port, 'GET', '/api/overview', { cookie: sess2.cookie });
    assert.equal(afterExpiry.statusCode, 401);

    // 10. Rate-limit enforcement on /api/auth/bootstrap -> 429
    fakeNow += 61_000;
    for (let i = 0; i < 6; i += 1) {
      const r = await httpRequest(info.port, 'POST', '/api/auth/bootstrap', { origin: validOrigin }, { code: 'bad' });
      assert.equal(r.statusCode, 401);
    }
    const rateLimited = await httpRequest(info.port, 'POST', '/api/auth/bootstrap', { origin: validOrigin }, { code: 'bad' });
    assert.equal(rateLimited.statusCode, 429);
  } finally {
    await info.close();
  }

  // 11. Verify server.js startup stdout/stderr never logs bootstrap secrets
  const serverPath = path.resolve(__dirname, '..', 'src', 'server.js');
  const child = registerTestServerProc(spawn(process.execPath, [serverPath], {
    env: { ...process.env, OWNER_CONSOLE_PORT: '0', BROKER_PORT: String(deadPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  }));
  let out = '';
  let err = '';
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('server.js startup timeout')), 5000);
      child.stdout.on('data', (d) => {
        out += d.toString('utf8');
        if (out.includes('Owner Console listening on')) {
          clearTimeout(t);
          resolve();
        }
      });
      child.stderr.on('data', (d) => { err += d.toString('utf8'); });
      child.on('exit', (code) => {
        clearTimeout(t);
        reject(new Error(`server.js exited early (${code}): ${err}`));
      });
    });
    assert.doesNotMatch(out + err, /gov_session=|csrfToken|"code"\s*:|code=/i);
  } finally {
    await cleanupTestServerProc(child);
  }
});

test('GOV-P2-3.1-C1: Named Pipe ACL, bounded issuance, strict Content-Type, and launcher flow', async () => {
  // 1. C1-02: Windows Named Pipe ACL verification (positive + negative against Node default pipe)
  if (process.platform === 'win32') {
    const hardAuth = createAuthManager();
    const hardPipe = await hardAuth.startBootstrapPipe();
    try {
      const sddlRes = inspectWindowsPipeSddl(hardPipe);
      assert.equal(sddlRes.ok, true, `Expected strict CurrentUser+SYSTEM SDDL, got ${sddlRes.sddl}`);
      assert.equal(sddlRes.unexpectedAces.length, 0);
      assert.equal(sddlRes.sddl.includes('WD'), false, 'Everyone (WD) must not have access');
      assert.equal(sddlRes.sddl.includes('AN'), false, 'Anonymous (AN) must not have access');
    } finally {
      await hardAuth.stopBootstrapPipe();
    }

    const legacyAuth = createAuthManager({ useLegacyNodePipeForTest: true });
    const legacyPipe = await legacyAuth.startBootstrapPipe();
    try {
      const negRes = inspectWindowsPipeSddl(legacyPipe);
      assert.equal(negRes.ok, false, 'Default Node.js pipe DACL must fail strict ACL check');
      assert.ok(negRes.unexpectedAces.some((a) => a.includes('WD') || a.includes('AN')));
    } finally {
      await legacyAuth.stopBootstrapPipe();
    }
  }

  // 2. C1-03 & C1-04: Bounded pipe issuance (no silent invalidation) & strict Content-Type
  let fakeNow = 1_700_000_000_000;
  const deadPort = await getFreePort();
  const app = createOwnerConsoleServer({
    port: 0,
    brokerPort: deadPort,
    ownerToken: 'c1-owner-tok',
    nowFn: () => fakeNow,
    maxPipeIssuances: 2,
    rateLimitWindowMs: 60_000,
  });
  const info = await app.start();
  const validOrigin = `http://127.0.0.1:${info.port}`;

  try {
    // Concurrent / repeated pipe connections must not invalidate first active code
    const [p1, p2] = await Promise.all([
      readBootstrapFromPipe(info.bootstrapPipePath),
      readBootstrapFromPipe(info.bootstrapPipePath),
    ]);
    const okOnes = [p1, p2].filter((x) => x.ok === true);
    const rejOnes = [p1, p2].filter((x) => x.ok === false);
    assert.equal(okOnes.length, 1);
    assert.equal(rejOnes.length, 1);
    assert.equal(rejOnes[0].error, 'BOOTSTRAP_ALREADY_ACTIVE');

    // C1-04: Strict Content-Type checks on POST /api/auth/bootstrap
    for (const badCt of [
      'text/plain',
      'application/jsonish',
      'application/json-patch+json',
      'application/json; charset=iso-8859-1',
      'application/json; foo=bar',
      'application/json; charset=utf-8; charset=utf-8',
      'application/json; ',
    ]) {
      const r = await new Promise((resolve, reject) => {
        const buf = Buffer.from(JSON.stringify({ code: okOnes[0].code }), 'utf8');
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: info.port,
            path: '/api/auth/bootstrap',
            method: 'POST',
            headers: {
              host: `127.0.0.1:${info.port}`,
              origin: validOrigin,
              'content-type': badCt,
              'content-length': buf.length,
            },
          },
          (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }
        );
        req.on('error', reject);
        req.write(buf);
        req.end();
      });
      assert.equal(r, 415, `Must reject Content-Type: ${badCt}`);
    }

    // Valid application/json; charset="UTF-8" succeeds with the original active code
    const validCtRes = await httpRequest(
      info.port,
      'POST',
      '/api/auth/bootstrap',
      { origin: validOrigin, 'content-type': 'application/json; charset="UTF-8"' },
      { code: okOnes[0].code }
    );
    assert.equal(validCtRes.statusCode, 200);

    // Exhaust maxPipeIssuances (2nd succeeds, 3rd is rate-limited)
    const issue2 = await readBootstrapFromPipe(info.bootstrapPipePath);
    assert.equal(issue2.ok, true);
    await httpRequest(info.port, 'POST', '/api/auth/bootstrap', { origin: validOrigin }, { code: issue2.code });
    const issue3 = await readBootstrapFromPipe(info.bootstrapPipePath);
    assert.equal(issue3.ok, false);
    assert.equal(issue3.error, 'BOOTSTRAP_ISSUANCE_RATE_LIMITED');
  } finally {
    await info.close();
  }

  // 3. C1-01: Manual bootstrap recovery fallback flow (clean URL, code only via pipe -> dialog -> POST /api/auth/bootstrap)
  const launchPort = await getFreePort();
  const launchRuntimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-p2-3-1-c1-'));
  let openedUrl = null;
  let dialogCode = null;
  const launched = await launchOwnerConsole({
    port: launchPort,
    brokerPort: deadPort,
    runtimeDir: launchRuntimeDir,
    manualBootstrapDialog: true,
    openBrowser: (u) => { openedUrl = u; return { mode: 'test-hook', url: u }; },
    showDialog: (c) => { dialogCode = c; return null; },
  });
  registerTestServerProc(launched && launched.serverProc);
  try {
    assert.equal(openedUrl, `http://127.0.0.1:${launchPort}`);
    assert.equal(openedUrl.includes('?'), false);
    assert.equal(openedUrl.includes(dialogCode), false);
    assert.ok(dialogCode && dialogCode.length >= 16);

    const ex = await httpRequest(
      launchPort,
      'POST',
      '/api/auth/bootstrap',
      { origin: `http://127.0.0.1:${launchPort}` },
      { code: dialogCode }
    );
    assert.equal(ex.statusCode, 200);
    assert.ok(ex.json.csrfToken);
  } finally {
    await cleanupTestServerProc(launched && launched.serverProc);
    fs.rmSync(launchRuntimeDir, { recursive: true, force: true });
  }
});

test('GOV-P2-4.1: Launcher-mediated one-click unlock, single-use/TTL/concurrency/security, manual fallback, and browser auto-exchange', async () => {
  const deadPort = await getFreePort();
  const consolePort = await getFreePort();
  const auth = createAuthManager({ launchArmTtlMs: 250, rateLimitMax: 20 });
  const srv = createOwnerConsoleServer({
    port: consolePort,
    brokerPort: deadPort,
    authManager: auth,
    brokerClient: {
      async getHealth() { return { ok: true, statusCode: 200, latencyMs: 1, data: { ok: true, paused: false, count: 0 } }; },
      async getTasks() { return { ok: true, statusCode: 200, latencyMs: 1, data: { tasks: [] } }; },
      async getSubscriptions() { return { ok: true, statusCode: 200, latencyMs: 1, data: { subscriptions: [] } }; },
      async getEvents() { return { ok: true, statusCode: 200, latencyMs: 1, data: { events: [], latestSeq: 0, oldestSeq: 0 } }; },
      async postPause() { return { ok: true, statusCode: 200, latencyMs: 1, data: { paused: true } }; },
      async postResume() { return { ok: true, statusCode: 200, latencyMs: 1, data: { paused: false } }; },
    },
  });
  const info = await srv.start();
  try {
    // 1. Missing arm -> 401
    const missingRes = await httpRequest(
      consolePort,
      'POST',
      '/api/auth/launcher-exchange',
      { origin: `http://127.0.0.1:${consolePort}`, 'sec-fetch-site': 'same-origin' },
      {}
    );
    assert.equal(missingRes.statusCode, 401);

    // 2. Invalid pipe commands must fail closed and NOT arm unlock
    const sendRawPipe = (msg) => new Promise((resolve, reject) => {
      const sock = net.createConnection(info.bootstrapPipePath);
      let raw = '';
      sock.setEncoding('utf8');
      sock.on('connect', () => sock.write(msg));
      sock.on('data', (c) => { raw += c; if (raw.includes('\n')) sock.end(); });
      sock.on('end', () => resolve(JSON.parse(raw.trim())));
      sock.on('error', reject);
    });
    const badJson = await sendRawPipe('not-json\n');
    assert.equal(badJson.ok, false);
    assert.equal(badJson.error, 'INVALID_PIPE_COMMAND');
    const badAction = await sendRawPipe(JSON.stringify({ action: 'evil_unlock' }) + '\n');
    assert.equal(badAction.ok, false);
    assert.equal(badAction.error, 'UNKNOWN_PIPE_ACTION');

    // 3. Arm via real Named Pipe -> security boundary rejections must NOT consume arm
    const armed = await armLaunchUnlockOnPipe(info.bootstrapPipePath);
    assert.equal(armed.ok, true);
    assert.equal(armed.armed, true);
    assert.ok(Number.isInteger(armed.expiresAt));

    const getRes = await httpRequest(
      consolePort,
      'GET',
      '/api/auth/launcher-exchange',
      { origin: `http://127.0.0.1:${consolePort}`, 'sec-fetch-site': 'same-origin' }
    );
    assert.equal(getRes.statusCode, 405);

    const queryRes = await httpRequest(
      consolePort,
      'POST',
      '/api/auth/launcher-exchange?token=abc',
      { origin: `http://127.0.0.1:${consolePort}`, 'sec-fetch-site': 'same-origin' },
      {}
    );
    assert.equal(queryRes.statusCode, 400);

    const noFetchSite = await httpRequest(
      consolePort,
      'POST',
      '/api/auth/launcher-exchange',
      { origin: `http://127.0.0.1:${consolePort}` },
      {}
    );
    assert.equal(noFetchSite.statusCode, 403);

    const crossSite = await httpRequest(
      consolePort,
      'POST',
      '/api/auth/launcher-exchange',
      { origin: `http://127.0.0.1:${consolePort}`, 'sec-fetch-site': 'cross-site' },
      {}
    );
    assert.equal(crossSite.statusCode, 403);

    const badOrigin = await httpRequest(
      consolePort,
      'POST',
      '/api/auth/launcher-exchange',
      { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' },
      {}
    );
    assert.equal(badOrigin.statusCode, 403);

    const badContentType = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: consolePort,
        path: '/api/auth/launcher-exchange',
        method: 'POST',
        headers: {
          host: `127.0.0.1:${consolePort}`,
          origin: `http://127.0.0.1:${consolePort}`,
          'sec-fetch-site': 'same-origin',
          'content-type': 'text/plain',
          'content-length': '2',
        },
      }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.write('{}');
      req.end();
    });
    assert.equal(badContentType, 415);

    // 4. Concurrent exchange race -> strictly ONE 200 and ONE 401
    const [ex1, ex2] = await Promise.all([
      httpRequest(consolePort, 'POST', '/api/auth/launcher-exchange', { origin: `http://127.0.0.1:${consolePort}`, 'sec-fetch-site': 'same-origin' }, {}),
      httpRequest(consolePort, 'POST', '/api/auth/launcher-exchange', { origin: `http://127.0.0.1:${consolePort}`, 'sec-fetch-site': 'same-origin' }, {}),
    ]);
    const codes = [ex1.statusCode, ex2.statusCode].sort((a, b) => a - b);
    assert.deepEqual(codes, [200, 401]);
    const winner = ex1.statusCode === 200 ? ex1 : ex2;
    const setCookie = Array.isArray(winner.headers['set-cookie']) ? winner.headers['set-cookie'][0] : winner.headers['set-cookie'];
    assert.ok(setCookie && setCookie.startsWith('gov_session=') && setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Strict'));
    const cookie = setCookie.split(';')[0];

    // 5. Issued session + CSRF token work for authenticated GET & POST
    const sessRes = await httpRequest(consolePort, 'GET', '/api/session', { cookie });
    assert.equal(sessRes.statusCode, 200);
    assert.equal(sessRes.json.authenticated, true);
    const diagRes = await httpRequest(
      consolePort,
      'POST',
      '/api/diagnostics/run',
      { cookie, origin: `http://127.0.0.1:${consolePort}`, 'x-governance-csrf': winner.json.csrfToken },
      {}
    );
    assert.equal(diagRes.statusCode, 200);

    // 6. Expiry enforcement
    await armLaunchUnlockOnPipe(info.bootstrapPipePath);
    await new Promise((r) => setTimeout(r, 320));
    const expiredRes = await httpRequest(
      consolePort,
      'POST',
      '/api/auth/launcher-exchange',
      { origin: `http://127.0.0.1:${consolePort}`, 'sec-fetch-site': 'same-origin' },
      {}
    );
    assert.equal(expiredRes.statusCode, 401);

    // 7. Manual bootstrap recovery fallback still works when launch arm expired/absent
    const bootPipe = await readBootstrapFromPipe(info.bootstrapPipePath);
    assert.equal(bootPipe.ok, true);
    const bootExch = await httpRequest(
      consolePort,
      'POST',
      '/api/auth/bootstrap',
      { origin: `http://127.0.0.1:${consolePort}` },
      { code: bootPipe.code }
    );
    assert.equal(bootExch.statusCode, 200);
    assert.ok(bootExch.json.csrfToken);

    // 8. Browser app.js automatically invokes POST /api/auth/launcher-exchange on 401 without localStorage/sessionStorage
    const appJs = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
    assert.ok(appJs.includes('/api/auth/launcher-exchange'));
    assert.ok(appJs.includes('/api/auth/request-bootstrap-dialog'));
    assert.equal(appJs.includes('localStorage'), false);
    assert.equal(appJs.includes('sessionStorage'), false);
    const indexHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    assert.ok(indexHtml.includes('id="request-bootstrap-btn"'));

    // 9. GOV-P2-4.1-C1: Delayed Named Pipe command (> 80ms threshold, e.g. 250ms) is still recognized on real Windows Named Pipe
    const delayedArm = await new Promise((resolve, reject) => {
      const sock = net.createConnection(info.bootstrapPipePath);
      let raw = '';
      sock.setEncoding('utf8');
      sock.on('connect', () => {
        setTimeout(() => {
          sock.write(JSON.stringify({ action: 'arm_launch_unlock' }) + '\n');
        }, 250);
      });
      sock.on('data', (c) => { raw += c; if (raw.includes('\n')) sock.end(); });
      sock.on('end', () => resolve(JSON.parse(raw.trim())));
      sock.on('error', reject);
    });
    assert.equal(delayedArm.ok, true);
    assert.equal(delayedArm.armed, true);
    const delayedExch = await httpRequest(
      consolePort,
      'POST',
      '/api/auth/launcher-exchange',
      { origin: `http://127.0.0.1:${consolePort}`, 'sec-fetch-site': 'same-origin' },
      {}
    );
    assert.equal(delayedExch.statusCode, 200);
    assert.ok(delayedExch.json.csrfToken);

    // 10. GOV-P2-4.1-C1: POST /api/auth/request-bootstrap-dialog enforces security boundaries and never returns secrets
    const dlgNoFetch = await httpRequest(
      consolePort,
      'POST',
      '/api/auth/request-bootstrap-dialog',
      { origin: `http://127.0.0.1:${consolePort}` },
      {}
    );
    assert.equal(dlgNoFetch.statusCode, 403);
    const dlgOk = await httpRequest(
      consolePort,
      'POST',
      '/api/auth/request-bootstrap-dialog',
      { origin: `http://127.0.0.1:${consolePort}`, 'sec-fetch-site': 'same-origin' },
      {}
    );
    assert.equal(dlgOk.statusCode, 200);
    assert.equal(dlgOk.json.ok, true);
    assert.equal(dlgOk.json.requested, true);
    assert.equal(dlgOk.json.code, undefined);
    const dlgRate = await httpRequest(
      consolePort,
      'POST',
      '/api/auth/request-bootstrap-dialog',
      { origin: `http://127.0.0.1:${consolePort}`, 'sec-fetch-site': 'same-origin' },
      {}
    );
    assert.equal(dlgRate.statusCode, 429);
  } finally {
    await info.close();
  }
});

test('GOV-P2-4.1-CLEANUP: Spawned test server.js processes are terminated and verified NOT_FOUND on assertion failure or early test-process exit', async () => {
  const deadPort = await getFreePort();
  const serverPath = path.resolve(__dirname, '..', 'src', 'server.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cleanup-reg-'));
  const unrelatedProc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], {
    stdio: 'ignore',
    windowsHide: true,
  });

  try {
    // 1. Assertion failure inside test try/finally terminates spawned server.js and verifies NOT_FOUND
    const srvFail = registerTestServerProc(spawn(process.execPath, [serverPath], {
      env: { ...process.env, OWNER_CONSOLE_PORT: '0', BROKER_PORT: String(deadPort) },
      stdio: ['ignore', 'pipe', 'pipe'],
    }));
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('server.js startup timeout')), 5000);
      let out = '';
      srvFail.stdout.on('data', (d) => {
        out += d.toString('utf8');
        if (out.includes('Owner Console listening on')) {
          clearTimeout(t);
          resolve();
        }
      });
      srvFail.on('exit', (code) => { clearTimeout(t); reject(new Error(`early exit ${code}`)); });
    });

    await assert.rejects(async () => {
      try {
        assert.fail('Simulated assertion failure after server spawn');
      } finally {
        await cleanupTestServerProc(srvFail);
      }
    }, /Simulated assertion failure/);

    const afterFailCheck = await inspectWindowsProcess(srvFail.pid);
    assert.equal(afterFailCheck.status, 'NOT_FOUND');

    // 2. Early test-process exit (process.exit(1)) still terminates tracked server.js via exit hook
    const pidFile = path.join(tmpDir, 'spawned-pid.txt');
    const runnerScript = path.join(tmpDir, 'early-exit-runner.js');
    fs.writeFileSync(runnerScript, [
      `const fs = require('node:fs');`,
      `const { spawn } = require('node:child_process');`,
      `const tracked = new Set();`,
      `process.on('exit', () => { for (const pid of tracked) { try { process.kill(pid, 'SIGKILL'); } catch {} } });`,
      `const child = spawn(process.execPath, [${JSON.stringify(serverPath)}], {`,
      `  env: { ...process.env, OWNER_CONSOLE_PORT: '0', BROKER_PORT: ${JSON.stringify(String(deadPort))} },`,
      `  stdio: ['ignore', 'pipe', 'pipe'],`,
      `});`,
      `tracked.add(child.pid);`,
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid), 'utf8');`,
      `let out = '';`,
      `child.stdout.on('data', (d) => {`,
      `  out += d.toString('utf8');`,
      `  if (out.includes('Owner Console listening on')) process.exit(1);`,
      `});`,
    ].join('\n'), 'utf8');

    await new Promise((resolve) => {
      const runner = spawn(process.execPath, [runnerScript], { stdio: 'ignore', windowsHide: true });
      runner.once('exit', () => resolve());
    });
    const earlyPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    assert.ok(Number.isInteger(earlyPid) && earlyPid > 0);
    await new Promise((r) => setTimeout(r, 200));
    const earlyCheck = await inspectWindowsProcess(earlyPid);
    assert.equal(earlyCheck.status, 'NOT_FOUND', 'Tracked server.js must be NOT_FOUND after early test-process exit');

    // 3. Verify unrelated process was NOT terminated by test cleanup
    const unrelatedCheck = await inspectWindowsProcess(unrelatedProc.pid);
    assert.equal(unrelatedCheck.status, 'FOUND', 'Unrelated process must remain running untouched by test cleanup');
  } finally {
    try { await terminateProcessByPid(unrelatedProc.pid); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
