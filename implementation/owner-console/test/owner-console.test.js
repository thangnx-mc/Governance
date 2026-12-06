const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { startBroker } = require('../../broker/src/broker');
const { createOwnerConsoleServer } = require('../src/server');

function httpRequest(port, method, reqPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: { host: `127.0.0.1:${port}`, ...headers },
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
    req.end();
  });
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

    // 1. Static HTML & CSP & zero secret leakage
    const htmlRes = await httpRequest(consoleInfo.port, 'GET', '/');
    assert.equal(htmlRes.statusCode, 200);
    assert.match(htmlRes.headers['content-security-policy'], /default-src 'self'/);
    assert.equal(htmlRes.raw.includes(ownerToken), false);

    // 2. Dashboard (/api/overview)
    const ov = await httpRequest(consoleInfo.port, 'GET', '/api/overview');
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
    const conn = await httpRequest(consoleInfo.port, 'GET', '/api/connections');
    assert.equal(conn.statusCode, 200);
    assert.equal(conn.raw.includes(secretVal), false);
    assert.equal(conn.raw.includes(ownerToken), false);
    const subConn = conn.json.connections.find((c) => c.component.includes('chatgpt-oc-test'));
    assert.ok(subConn);
    assert.equal(subConn.verifiedState, 'ACTIVE');
    const mcpConn = conn.json.connections.find((c) => c.component.includes('broker-mcp.js'));
    assert.equal(mcpConn.verifiedState, 'UNKNOWN');

    // 4. Task Monitor (/api/tasks)
    const tasks = await httpRequest(consoleInfo.port, 'GET', '/api/tasks');
    assert.equal(tasks.statusCode, 200);
    assert.equal(tasks.json.ok, true);
    assert.equal(tasks.json.tasks.length, 1);
    assert.equal(tasks.json.tasks[0].id, tRes.json.task.id);
    assert.equal(tasks.json.tasks[0].state, 'AWAITING_APPROVAL');

    // 5. Event Timeline (/api/events)
    const events = await httpRequest(consoleInfo.port, 'GET', '/api/events');
    assert.equal(events.statusCode, 200);
    assert.equal(events.json.ok, true);
    assert.ok(events.json.events.length >= 1);
    assert.equal(events.raw.includes(secretVal), false);
    assert.equal(events.raw.includes(ownerToken), false);

    // 6. Diagnostics (POST /api/diagnostics/run)
    const diag = await httpRequest(consoleInfo.port, 'POST', '/api/diagnostics/run', {
      origin: `http://127.0.0.1:${consoleInfo.port}`,
    });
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
    const ov = await httpRequest(authInfo.port, 'GET', '/api/overview');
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
    const first = await httpRequest(staleInfo.port, 'GET', '/api/overview');
    assert.equal(first.json.brokerLayers.requestSucceeded, true);
    assert.ok(first.json.lastSuccessfulCommunicationAt);

    await staleBroker.close();
    await new Promise((r) => setTimeout(r, 25));

    const ovAfter = await httpRequest(staleInfo.port, 'GET', '/api/overview');
    assert.equal(ovAfter.json.brokerLayers.processAlive, 'UNREACHABLE');
    assert.equal(ovAfter.json.stale.isStale, true);
    assert.ok(ovAfter.json.lastSuccessfulCommunicationAt);
    assert.ok(ovAfter.json.warnings.some((w) => /stale/i.test(w)));

    const tasksAfter = await httpRequest(staleInfo.port, 'GET', '/api/tasks');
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
    const ov = await httpRequest(unavailInfo.port, 'GET', '/api/overview');
    assert.equal(ov.statusCode, 200);
    assert.equal(ov.json.brokerLayers.processAlive, 'UNREACHABLE');
    assert.equal(ov.json.brokerLayers.serviceResponding, false);
    assert.equal(ov.json.brokerLayers.protocolHandshake, false);
    assert.equal(ov.json.brokerLayers.requestSucceeded, false);
    assert.ok(ov.json.lastError);

    const tasks = await httpRequest(unavailInfo.port, 'GET', '/api/tasks');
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
    const ov = await httpRequest(toInfo.port, 'GET', '/api/overview');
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
    const res = await httpRequest(consoleInfo.port, 'GET', '/api/events');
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
    const first = await httpRequest(failInfo.port, 'GET', '/api/events');
    assert.equal(first.json.ok, true);
    assert.equal(first.json.cursorRecoveryState, 'NONE');
    assert.deepEqual(first.json.events.map((e) => e.seq), [10]);

    mode = 'expire_and_fail_retry';
    await new Promise((r) => setTimeout(r, 15));
    const failed = await httpRequest(failInfo.port, 'GET', '/api/events');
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
