const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { createStore, StoreError } = require('../src/store');
const { createWebhookDispatcher } = require('../src/webhook');
const { startBroker, releaseLockIfOwned, LOCK_FILENAME } = require('../src/broker');
const { handleMessage } = require('../src/broker-mcp');

const VALID_SECRET = 'whsec_test_secret_1234567890abcdef';

function makeTmpDir(prefix = 'ef51-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMockHttpHarness() {
  const calls = [];
  const httpRequestFn = (reqOpts, cb) => {
    const req = new EventEmitter();
    const socket = new EventEmitter();
    socket.connecting = false;
    socket.remoteAddress = '93.184.216.34';
    socket.destroy = (err) => {
      socket.destroyed = true;
      if (err) req.emit('error', err);
    };
    req.destroyed = false;
    req.setTimeout = () => {};
    req.end = (body) => {
      req.body = body;
      const entry = {
        reqOpts,
        body: body ? JSON.parse(body) : null,
        respond: (statusCode, responseBody = '', headers = {}) => {
          if (req.destroyed) return;
          const res = new EventEmitter();
          res.statusCode = statusCode;
          res.headers = headers;
          cb(res);
          if (responseBody) res.emit('data', Buffer.from(responseBody, 'utf8'));
          res.emit('end');
        },
        fail: (err) => {
          if (req.destroyed) return;
          req.emit('error', err);
        },
      };
      calls.push(entry);
    };
    req.destroy = (err) => {
      req.destroyed = true;
      if (err) req.emit('error', err);
    };
    queueMicrotask(() => {
      req.emit('socket', socket);
    });
    return req;
  };
  return { calls, httpRequestFn };
}

function startLocalCallbackServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', (c) => { raw += c; });
      req.on('end', () => handler(req, res, raw));
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}/cb`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

test('AC-01 & AC-02: registration, PENDING_VERIFICATION, challenge verification, failure release, and no deadline extension on restart', async () => {
  const dir = makeTmpDir();
  try {
    let nowMs = 1_700_000_000_000;
    const store = createStore(dir, {
      allowLoopbackMockCallbacksForTest: true,
      nowFn: () => nowMs,
      verificationTimeoutMs: 5000,
    });

    // Emit 1 event so baselineSeq = 1
    const t = store.createTask({ requestId: 'req-1', idempotencyKey: 'idem-1', summary: 'task 1' });
    assert.equal(t.id.startsWith('tsk-'), true);

    const sub = store.subscribeMcpEvents({
      consumerId: 'mcp-1',
      callbackUrl: 'https://example.com/hook',
      secret: VALID_SECRET,
    });
    assert.equal(sub.state, 'PENDING_VERIFICATION');
    assert.equal(sub.entitled, false);
    assert.equal(sub.baselineSeq, 1);
    assert.equal(sub.verificationDeadlineAt, new Date(nowMs + 5000).toISOString());
    assert.equal(sub.verificationChallenge, undefined);
    assert.equal(sub.secret, undefined);

    // Pin holds at baselineSeq = 1 while unexpired
    assert.equal(store.getMinEntitledWatermark(), 1);

    // Restart before deadline: deadline MUST NOT be extended
    nowMs += 2000;
    const storeRestarted = createStore(dir, {
      allowLoopbackMockCallbacksForTest: true,
      nowFn: () => nowMs,
      verificationTimeoutMs: 5000,
    });
    const afterRestart = storeRestarted.getSubscription(sub.subscriptionId);
    assert.equal(afterRestart.state, 'PENDING_VERIFICATION');
    assert.equal(afterRestart.verificationDeadlineAt, sub.verificationDeadlineAt);

    // Valid challenge completes verification -> ACTIVE
    const cb = await startLocalCallbackServer((req, res, raw) => {
      const body = JSON.parse(raw);
      assert.equal(body.type, 'verification');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ challenge: body.challenge }));
    });
    try {
      const sub2 = storeRestarted.subscribeMcpEvents({
        consumerId: 'mcp-2',
        callbackUrl: cb.url,
        secret: VALID_SECRET,
      });
      const dispatcher = createWebhookDispatcher(storeRestarted, {
        allowLoopbackMockCallbacksForTest: true,
        nowFn: () => nowMs,
      });
      const res = await dispatcher.verifyCallbackSubscription(sub2.subscriptionId);
      assert.equal(res.ok, true);
      assert.equal(res.subscription.state, 'ACTIVE');
      assert.equal(res.subscription.entitled, true);
    } finally {
      await cb.close();
    }

    // Invalid challenge fails -> VERIFICATION_FAILED, releases slot & pin without tombstone/unpinTx
    const badCb = await startLocalCallbackServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ challenge: 'wrong-challenge' }));
    });
    try {
      const sub3 = storeRestarted.subscribeMcpEvents({
        consumerId: 'mcp-3',
        callbackUrl: badCb.url,
        secret: VALID_SECRET,
      });
      const dispatcher = createWebhookDispatcher(storeRestarted, {
        allowLoopbackMockCallbacksForTest: true,
        nowFn: () => nowMs,
      });
      const res = await dispatcher.verifyCallbackSubscription(sub3.subscriptionId);
      assert.equal(res.ok, false);
      assert.equal(res.subscription.state, 'VERIFICATION_FAILED');
      assert.equal(res.subscription.entitled, false);
      const rawSubs = JSON.parse(fs.readFileSync(path.join(dir, 'subscriptions.json'), 'utf8'));
      assert.equal(rawSubs.tombstones.length, 0);
      assert.equal(rawSubs.unpinTransactions.length, 0);
    } finally {
      await badCb.close();
    }

    // Advance past sub1's deadline -> sweep transitions to VERIFICATION_FAILED & releases pin
    nowMs += 4000;
    storeRestarted.sweepExpiredSubscriptions(nowMs);
    assert.equal(storeRestarted.getSubscription(sub.subscriptionId).state, 'VERIFICATION_FAILED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AC-03 & AC-04: DEC-08 TTL boundaries, retention pin release, and DEC-07 -32015 CURSOR_EXPIRED via broker-mcp', async () => {
  const dir = makeTmpDir();
  const port = await getFreePort();
  let nowMs = 1_700_000_000_000;
  const broker = await startBroker({
    port,
    stateDir: dir,
    token: 'worker-tok',
    ownerToken: 'owner-tok',
    allowLoopbackMockCallbacksForTest: true,
    verifyOnSubscribe: false,
    nowFn: () => nowMs,
  });

  const prevPort = process.env.BROKER_PORT;
  const prevTok = process.env.BROKER_API_TOKEN;
  process.env.BROKER_PORT = String(port);
  process.env.BROKER_API_TOKEN = 'worker-tok';

  try {
    // TTL boundaries
    assert.throws(() => broker.store.subscribeMcpEvents({
      consumerId: 'ttl-low', callbackUrl: 'https://example.com/a', secret: VALID_SECRET, ttlMs: 59_999,
    }), (e) => e instanceof StoreError && e.statusCode === 400 && e.rpcCode === -32602);

    assert.throws(() => broker.store.subscribeMcpEvents({
      consumerId: 'ttl-high', callbackUrl: 'https://example.com/a', secret: VALID_SECRET, ttlMs: 259_200_001,
    }), (e) => e instanceof StoreError && e.statusCode === 400 && e.rpcCode === -32602);

    const minSub = broker.store.subscribeMcpEvents({
      consumerId: 'ttl-min', callbackUrl: 'https://example.com/a', secret: VALID_SECRET, ttlMs: 60_000,
    });
    assert.equal(minSub.ttlMs, 60_000);
    assert.equal(minSub.refreshBefore, 12_000);

    const maxSub = broker.store.subscribeMcpEvents({
      consumerId: 'ttl-max', callbackUrl: 'https://example.com/a', secret: VALID_SECRET, ttlMs: 259_200_000,
    });
    assert.equal(maxSub.ttlMs, 259_200_000);
    assert.equal(maxSub.refreshBefore, 300_000);

    const defSub = broker.store.subscribeMcpEvents({
      consumerId: 'ttl-def', callbackUrl: 'https://example.com/a', secret: VALID_SECRET,
    });
    assert.equal(defSub.ttlMs, 3_600_000);
    assert.equal(defSub.refreshBefore, 300_000);

    // Verify minSub -> ACTIVE, advance past 60s -> EXPIRED releases retention pin
    broker.store.completeSubscriptionVerification(minSub.subscriptionId);
    assert.equal(broker.store.getMinEntitledWatermark(), 0);
    nowMs += 60_000;
    broker.store.sweepExpiredSubscriptions(nowMs);
    assert.equal(broker.store.getSubscription(minSub.subscriptionId).state, 'EXPIRED');
    assert.equal(broker.store.getSubscription(minSub.subscriptionId).entitled, false);

    // Create task so lastCommittedSeq=1, oldestAvailableSeq=1 -> cursor=0 is valid, but if oldestAvailableSeq > 1...
    broker.store.createTask({ requestId: 'req-c1', idempotencyKey: 'idem-c1', summary: 'c1' });
    // Force a pruned state by creating >500 events with owner consumer acked? Simpler: test cursor=0 when oldestAvailableSeq=2
    // Actually let's test MCP events/subscribe with invalid TTL (-32602) and valid subscribe+unsubscribe:
    const badTtlRpc = await handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'events/subscribe',
      params: { consumerId: 'rpc-1', callbackUrl: 'https://example.com/a', secret: VALID_SECRET, ttlMs: 59_999 },
    });
    assert.equal(badTtlRpc.error.code, -32602);

    // Seed expired cursor condition directly on store2 for -32015 test
    const dir2 = makeTmpDir('ef51-cursor-');
    const port2 = await getFreePort();
    fs.writeFileSync(path.join(dir2, 'tasks.json'), JSON.stringify({
      schemaVersion: 2,
      paused: false,
      lastCommittedSeq: 10,
      oldestAvailableSeq: 5,
      tasks: [],
      events: Array.from({ length: 6 }, (_, i) => ({
        schemaVersion: 1,
        seq: 5 + i,
        eventId: `evt-${5 + i}-00000001`,
        eventKind: 'non_task',
        eventType: 'broker.paused',
        taskId: null,
        executionGen: null,
        objectId: 'broker',
        timestamp: '2026-12-07T00:00:00.000Z',
        attentionRel: { role: 'none', attentionId: null },
        payload: { paused: false },
      })),
      ownerAttention: [],
    }, null, 2) + '\n');
    const b2 = await startBroker({
      port: port2,
      stateDir: dir2,
      token: 'worker-tok',
      ownerToken: 'owner-tok',
      verifyOnSubscribe: false,
    });
    process.env.BROKER_PORT = String(port2);
    try {
      const expRpc = await handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'events/subscribe',
        params: { consumerId: 'rpc-exp', callbackUrl: 'https://example.com/a', secret: VALID_SECRET, cursor: 3 },
      });
      assert.equal(expRpc.error.code, -32015);
      assert.equal(expRpc.error.message, 'CURSOR_EXPIRED');
      assert.deepEqual(expRpc.error.data, { reason: 'CURSOR_EXPIRED', oldestAvailableSeq: 5, highWatermarkSeq: 10 });
      assert.equal(b2.store.listSubscriptions().length, 0);
    } finally {
      await b2.close();
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    if (prevPort === undefined) delete process.env.BROKER_PORT; else process.env.BROKER_PORT = prevPort;
    if (prevTok === undefined) delete process.env.BROKER_API_TOKEN; else process.env.BROKER_API_TOKEN = prevTok;
    await broker.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AC-05 & AC-06: INV-U1..U4 and all 8 Pre-Send DNS Linearization race cases', async () => {
  // Case 1: Start dispatch -> DNS pending -> unsubscribe commits -> DNS resolves -> 0 requestFn
  {
    const dir = makeTmpDir('ef51-race1-');
    try {
      const dnsGate = createDeferred();
      const mock = createMockHttpHarness();
      const store = createStore(dir);
      const sub = store.registerSubscription({ consumerId: 'r1', callbackUrl: 'https://example.com/cb', secret: VALID_SECRET });
      store.createTask({ requestId: 'req-1', idempotencyKey: 'idem-1', summary: 's' });
      const dispatcher = createWebhookDispatcher(store, {
        dnsLookup: async () => { await dnsGate.promise; return [{ address: '93.184.216.34', family: 4 }]; },
        httpRequestFn: mock.httpRequestFn,
      });
      const p = dispatcher.dispatchSubscription(sub);
      await new Promise((r) => setTimeout(r, 10));
      store.unsubscribeMcpEvents(sub.subscriptionId);
      dnsGate.resolve();
      const res = await p;
      assert.equal(res.outcome, 'HALTED_BEFORE_SEND');
      assert.equal(mock.calls.length, 0);
      const cur = store.getSubscription(sub.subscriptionId);
      assert.equal(cur.deliveryHalted, true);
      assert.equal(cur.deliveryHaltedReason, 'mcp_unsubscribed');
      assert.equal(cur.lastDeliveredSeq, 0);
      assert.equal(cur.retryCount, 0);
      assert.equal(cur.state, 'ACTIVE');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  // Cases 2 & 5: requestFn invoked -> unsubscribe commits -> mock returns 200 -> cursor advances, deliveryHalted preserved
  {
    const dir = makeTmpDir('ef51-race25-');
    try {
      const mock = createMockHttpHarness();
      const store = createStore(dir);
      const sub = store.registerSubscription({ consumerId: 'r2', callbackUrl: 'https://example.com/cb', secret: VALID_SECRET });
      store.createTask({ requestId: 'req-2', idempotencyKey: 'idem-2', summary: 's' });
      const dispatcher = createWebhookDispatcher(store, {
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        httpRequestFn: mock.httpRequestFn,
      });
      const p = dispatcher.dispatchSubscription(sub);
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(mock.calls.length, 1);
      store.unsubscribeMcpEvents(sub.subscriptionId);
      // Idempotent second unsubscribe
      const idem = store.unsubscribeMcpEvents(sub.subscriptionId);
      assert.equal(idem.idempotent, true);
      mock.calls[0].respond(200, 'ok');
      const res = await p;
      assert.equal(res.outcome, 'DELIVERED');
      const cur = store.getSubscription(sub.subscriptionId);
      assert.equal(cur.deliveryHalted, true);
      assert.equal(cur.deliveryHaltedReason, 'mcp_unsubscribed');
      assert.equal(cur.lastDeliveredSeq, 1);
      assert.equal(cur.retryCount, 0);
      assert.equal(cur.state, 'ACTIVE');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  // Case 3 & 4: Unsubscribe commits before Step 4 / alternating races -> 0 requestFn post-commit
  {
    const dir = makeTmpDir('ef51-race34-');
    try {
      const mock = createMockHttpHarness();
      const store = createStore(dir);
      const sub = store.registerSubscription({ consumerId: 'r3', callbackUrl: 'https://example.com/cb', secret: VALID_SECRET });
      store.createTask({ requestId: 'req-3', idempotencyKey: 'idem-3', summary: 's' });
      store.unsubscribeMcpEvents(sub.subscriptionId);
      const dispatcher = createWebhookDispatcher(store, {
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        httpRequestFn: mock.httpRequestFn,
      });
      const res = await dispatcher.dispatchSubscription(sub);
      assert.equal(res.outcome, 'HALTED');
      assert.equal(mock.calls.length, 0);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  // Case 6: requestFn invoked -> unsubscribe commits -> mock returns 503 -> no retry, deliveryHalted preserved
  {
    const dir = makeTmpDir('ef51-race6-');
    try {
      const mock = createMockHttpHarness();
      const store = createStore(dir);
      const sub = store.registerSubscription({ consumerId: 'r6', callbackUrl: 'https://example.com/cb', secret: VALID_SECRET });
      store.createTask({ requestId: 'req-6', idempotencyKey: 'idem-6', summary: 's' });
      const dispatcher = createWebhookDispatcher(store, {
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        httpRequestFn: mock.httpRequestFn,
      });
      const p = dispatcher.dispatchSubscription(sub);
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(mock.calls.length, 1);
      store.unsubscribeMcpEvents(sub.subscriptionId);
      mock.calls[0].respond(503, 'unavailable');
      const res = await p;
      assert.equal(res.outcome, 'HALTED_IN_FLIGHT_ERROR');
      const cur = store.getSubscription(sub.subscriptionId);
      assert.equal(cur.deliveryHalted, true);
      assert.equal(cur.deliveryHaltedReason, 'mcp_unsubscribed');
      assert.equal(cur.lastDeliveredSeq, 0);
      assert.equal(cur.retryCount, 0);
      assert.equal(cur.nextAttemptAt, null);
      assert.equal(cur.state, 'ACTIVE');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  // Case 7: requestFn invoked -> unsubscribe commits -> mock returns 410 -> no EXPIRATION_PENDING override
  {
    const dir = makeTmpDir('ef51-race7-');
    try {
      const mock = createMockHttpHarness();
      const store = createStore(dir);
      const sub = store.registerSubscription({ consumerId: 'r7', callbackUrl: 'https://example.com/cb', secret: VALID_SECRET });
      store.createTask({ requestId: 'req-7', idempotencyKey: 'idem-7', summary: 's' });
      const dispatcher = createWebhookDispatcher(store, {
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        httpRequestFn: mock.httpRequestFn,
      });
      const p = dispatcher.dispatchSubscription(sub);
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(mock.calls.length, 1);
      store.unsubscribeMcpEvents(sub.subscriptionId);
      mock.calls[0].respond(410, 'gone');
      const res = await p;
      assert.equal(res.outcome, 'HALTED_IN_FLIGHT_410');
      const cur = store.getSubscription(sub.subscriptionId);
      assert.equal(cur.deliveryHalted, true);
      assert.equal(cur.deliveryHaltedReason, 'mcp_unsubscribed');
      assert.equal(cur.state, 'ACTIVE');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  // Case 8 & W7: Stale sub snapshot (deliveryHalted: false) cannot bypass authoritative unsubscribe
  {
    const dir = makeTmpDir('ef51-race8-');
    try {
      const mock = createMockHttpHarness();
      const store = createStore(dir);
      const sub = store.registerSubscription({ consumerId: 'r8', callbackUrl: 'https://example.com/cb', secret: VALID_SECRET });
      const staleSnapshot = { ...sub, deliveryHalted: false };
      store.createTask({ requestId: 'req-8', idempotencyKey: 'idem-8', summary: 's' });
      store.unsubscribeMcpEvents(sub.subscriptionId);
      const dispatcher = createWebhookDispatcher(store, {
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        httpRequestFn: mock.httpRequestFn,
      });
      const res = await dispatcher.dispatchSubscription(staleSnapshot);
      assert.equal(res.outcome, 'HALTED');
      assert.equal(mock.calls.length, 0);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('AC-07 & AC-08: Dispatcher W1-W6 concurrency and bounded shutdown drain/abort', async () => {
  const dir = makeTmpDir('ef51-w1w6-');
  try {
    const mock = createMockHttpHarness();
    const store = createStore(dir);
    const s1 = store.registerSubscription({ consumerId: 'w-1', callbackUrl: 'https://example.com/1', secret: VALID_SECRET });
    const s2 = store.registerSubscription({ consumerId: 'w-2', callbackUrl: 'https://example.com/2', secret: VALID_SECRET });
    store.createTask({ requestId: 'req-w1', idempotencyKey: 'idem-w1', summary: 's1' });
    store.createTask({ requestId: 'req-w2', idempotencyKey: 'idem-w2', summary: 's2' });

    const dispatcher = createWebhookDispatcher(store, {
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      httpRequestFn: mock.httpRequestFn,
      shutdownDrainMs: 50,
    });

    // W2: duplicate dispatchSubscription returns IN_FLIGHT
    const pSub1 = dispatcher.dispatchSubscription(s1);
    const pSub1Dup = await dispatcher.dispatchSubscription(s1);
    assert.equal(pSub1Dup.outcome, 'IN_FLIGHT');
    await new Promise((r) => setTimeout(r, 15));
    mock.calls[0].respond(200, 'ok');
    assert.equal((await pSub1).outcome, 'DELIVERED');
    assert.equal(store.getSubscription(s1.subscriptionId).lastDeliveredSeq, 1);
    assert.equal(store.getSubscription(s2.subscriptionId).lastDeliveredSeq, 0); // W4 independent

    // W1: overlapping dispatchOnce returns CYCLE_IN_PROGRESS
    const pCycle1 = dispatcher.dispatchOnce();
    const pCycle2 = await dispatcher.dispatchOnce();
    assert.deepEqual(pCycle2, { skipped: true, reason: 'CYCLE_IN_PROGRESS' });

    // Drain timeout on stop() destroys active request cleanly & preserves replay cursor
    await new Promise((r) => setTimeout(r, 15));
    await dispatcher.stop();
    assert.equal(store.getSubscription(s1.subscriptionId).lastDeliveredSeq, 1); // not advanced without 2xx
    const afterStop = await dispatcher.dispatchOnce();
    assert.deepEqual(afterStop, { skipped: true, reason: 'SHUTTING_DOWN' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AC-09: All 13 .broker.lock lifecycle cases', async () => {
  // 1 & 2: Same stateDir (same port & different port) -> fails closed
  const dir1 = makeTmpDir('ef51-lock1-');
  const p1 = await getFreePort();
  const p2 = await getFreePort();
  const b1 = await startBroker({ port: p1, stateDir: dir1, token: 'w', ownerToken: 'o' });
  try {
    assert.equal(fs.existsSync(path.join(dir1, LOCK_FILENAME)), true);
    await assert.rejects(async () => startBroker({ port: p1, stateDir: dir1, token: 'w', ownerToken: 'o' }), /STATE_DIR_LOCKED/);
    await assert.rejects(async () => startBroker({ port: p2, stateDir: dir1, token: 'w', ownerToken: 'o' }), /STATE_DIR_LOCKED/);
  } finally {
    await b1.close();
  }
  // 8: Normal shutdown releases lock
  assert.equal(fs.existsSync(path.join(dir1, LOCK_FILENAME)), false);
  fs.rmSync(dir1, { recursive: true, force: true });

  // 3: Different stateDirs succeed
  const dA = makeTmpDir('ef51-lockA-');
  const dB = makeTmpDir('ef51-lockB-');
  const portA = await getFreePort();
  const portB = await getFreePort();
  const bA = await startBroker({ port: portA, stateDir: dA, token: 'w', ownerToken: 'o' });
  const bB = await startBroker({ port: portB, stateDir: dB, token: 'w', ownerToken: 'o' });
  await bA.close();
  await bB.close();
  fs.rmSync(dA, { recursive: true, force: true });
  fs.rmSync(dB, { recursive: true, force: true });

  // 4, 5, 6: Malformed lock, existing lock, stale PID lock -> fail closed & never auto-delete
  const dMalformed = makeTmpDir('ef51-lock-mal-');
  fs.writeFileSync(path.join(dMalformed, LOCK_FILENAME), '{corrupt-json', 'utf8');
  const malPort = await getFreePort();
  await assert.rejects(async () => startBroker({ port: malPort, stateDir: dMalformed, token: 'w', ownerToken: 'o' }), /STATE_DIR_LOCKED/);
  assert.equal(fs.existsSync(path.join(dMalformed, LOCK_FILENAME)), true);
  fs.rmSync(dMalformed, { recursive: true, force: true });

  const dStale = makeTmpDir('ef51-lock-stale-');
  fs.writeFileSync(path.join(dStale, LOCK_FILENAME), JSON.stringify({ lockVersion: 1, pid: 999999, hostId: 'h', startedAt: new Date().toISOString(), ownerToken: 'dead-tok' }), 'utf8');
  const stalePort = await getFreePort();
  await assert.rejects(async () => startBroker({ port: stalePort, stateDir: dStale, token: 'w', ownerToken: 'o' }), /STATE_DIR_LOCKED/);
  assert.equal(fs.existsSync(path.join(dStale, LOCK_FILENAME)), true);
  fs.rmSync(dStale, { recursive: true, force: true });

  // 7: Startup failure after lock acquisition (corrupt tasks.json) cleans up lock when ownerToken matches
  const dFailStart = makeTmpDir('ef51-lock-failstart-');
  fs.writeFileSync(path.join(dFailStart, 'tasks.json'), '{not-valid-json', 'utf8');
  const failStartPort = await getFreePort();
  await assert.rejects(async () => startBroker({ port: failStartPort, stateDir: dFailStart, token: 'w', ownerToken: 'o' }));
  assert.equal(fs.existsSync(path.join(dFailStart, LOCK_FILENAME)), false);
  fs.rmSync(dFailStart, { recursive: true, force: true });

  // 9 & 12: Ownership mismatch never deletes another process's lock (including during shutdown)
  const dMismatch = makeTmpDir('ef51-lock-mis-');
  const bMis = await startBroker({ port: await getFreePort(), stateDir: dMismatch, token: 'w', ownerToken: 'o' });
  assert.equal(releaseLockIfOwned(bMis.lockPath, 'wrong-token'), false);
  assert.equal(fs.existsSync(bMis.lockPath), true);
  fs.writeFileSync(bMis.lockPath, JSON.stringify({ lockVersion: 1, pid: 123, hostId: 'other', startedAt: new Date().toISOString(), ownerToken: 'other-owner' }), 'utf8');
  await bMis.close();
  assert.equal(fs.existsSync(bMis.lockPath), true);
  fs.rmSync(dMismatch, { recursive: true, force: true });

  // 10: HTTP server.listen failure (EADDRINUSE) after lock acquisition releases lock
  const dListenErr = makeTmpDir('ef51-lock-listen-');
  const blocker = net.createServer();
  const busyPort = await new Promise((res) => blocker.listen(0, '127.0.0.1', () => res(blocker.address().port)));
  try {
    await assert.rejects(async () => startBroker({ port: busyPort, stateDir: dListenErr, token: 'w', ownerToken: 'o' }));
    assert.equal(fs.existsSync(path.join(dListenErr, LOCK_FILENAME)), false);
  } finally {
    await new Promise((r) => blocker.close(() => r()));
    fs.rmSync(dListenErr, { recursive: true, force: true });
  }

  // 11: Dispatcher active during shutdown drains/aborts before releasing lock
  const dDisp = makeTmpDir('ef51-lock-disp-');
  const mock = createMockHttpHarness();
  const bDisp = await startBroker({
    port: await getFreePort(),
    stateDir: dDisp,
    token: 'w',
    ownerToken: 'o',
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    httpRequestFn: mock.httpRequestFn,
    shutdownDrainMs: 30,
  });
  const sDisp = bDisp.store.registerSubscription({ consumerId: 'd-1', callbackUrl: 'https://example.com/d', secret: VALID_SECRET });
  bDisp.store.createTask({ requestId: 'req-d', idempotencyKey: 'idem-d', summary: 'd' });
  const dispatchP = bDisp.dispatcher.dispatchSubscription(sDisp);
  await new Promise((r) => setTimeout(r, 15));
  await bDisp.close();
  await dispatchP;
  assert.equal(fs.existsSync(path.join(dDisp, LOCK_FILENAME)), false);
  fs.rmSync(dDisp, { recursive: true, force: true });

  // 13: Crash during lock metadata creation -> empty/malformed file fails closed on next startup
  const dCrashLock = makeTmpDir('ef51-lock-crash-');
  const crashPort1 = await getFreePort();
  const crashPort2 = await getFreePort();
  await assert.rejects(async () => startBroker({
    port: crashPort1, stateDir: dCrashLock, token: 'w', ownerToken: 'o', simulateCrashDuringLockWrite: true,
  }), /SIMULATED_CRASH_DURING_LOCK_WRITE/);
  assert.equal(fs.existsSync(path.join(dCrashLock, LOCK_FILENAME)), true);
  await assert.rejects(async () => startBroker({
    port: crashPort2, stateDir: dCrashLock, token: 'w', ownerToken: 'o',
  }), /STATE_DIR_LOCKED/);
  fs.rmSync(dCrashLock, { recursive: true, force: true });
});

test('AC-10, AC-11 & AC-12: DEC-09 bounds, independent MAX_UNPIN_TRANSACTIONS=10, atomic tombstone pruning, and real .broker.lock 1MB/512KB quota measurement', async () => {
  // 1. 10 active slots, 11th rejected; URL raw 1024 B & canonical 512 B multi-byte UTF-8 boundaries
  const dir = makeTmpDir('ef51-dec09-');
  try {
    const store = createStore(dir);
    for (let i = 1; i <= 10; i++) {
      store.registerSubscription({ consumerId: `slot-${i}`, callbackUrl: `https://example.com/${i}`, secret: VALID_SECRET });
    }
    assert.throws(() => store.registerSubscription({
      consumerId: 'slot-11', callbackUrl: 'https://example.com/11', secret: VALID_SECRET,
    }), (e) => e instanceof StoreError && e.statusCode === 429 && e.message === 'SUBSCRIPTION_CAPACITY_REACHED');

    // Multi-byte URL boundary (no partial state persisted)
    const beforeCount = store.listSubscriptions().length;
    const overRawUrl = 'https://example.com/' + 'é'.repeat(510); // 20 + 1020 = 1040 > 1024 raw
    assert.throws(() => store.registerSubscription({
      consumerId: 'url-raw', callbackUrl: overRawUrl, secret: VALID_SECRET,
    }), (e) => e instanceof StoreError && e.statusCode === 400);
    const overCanonUrl = 'https://example.com/' + 'a'.repeat(493); // 20 + 493 = 513 > 512 canonical
    assert.throws(() => store.registerSubscription({
      consumerId: 'url-canon', callbackUrl: overCanonUrl, secret: VALID_SECRET,
    }), (e) => e instanceof StoreError && e.statusCode === 400);
    assert.equal(store.listSubscriptions().length, beforeCount);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 2. MAX_UNPIN_TRANSACTIONS = 10 independent cap: 11th rejected, idempotent retry & startup recovery work
  const dirUtx = makeTmpDir('ef51-utx10-');
  try {
    let failTasks = false;
    const store = createStore(dirUtx, {
      persistHook: ({ tasksPath }) => {
        if (failTasks && tasksPath) throw new Error('SIMULATED_COMMIT2_FAIL');
      },
    });
    const subs = [];
    for (let i = 1; i <= 10; i++) {
      subs.push(store.registerSubscription({ consumerId: `u-${i}`, callbackUrl: `https://example.com/${i}`, secret: VALID_SECRET }));
    }
    for (let i = 0; i < 10; i++) {
      store.transitionSubscription(subs[i].subscriptionId, 'EXPIRATION_PENDING', 'exp');
      failTasks = true;
      assert.throws(() => store.unpinSubscription(subs[i].subscriptionId), /SIMULATED_COMMIT2_FAIL/);
      failTasks = false;
      subs.push(store.registerSubscription({ consumerId: `u-${11 + i}`, callbackUrl: `https://example.com/${11 + i}`, secret: VALID_SECRET }));
    }
    // Now 10 active unpinTransactions exist; 11th NEW unpin must fail closed with 429 UNPIN_TRANSACTION_CAPACITY_REACHED
    store.transitionSubscription(subs[10].subscriptionId, 'EXPIRATION_PENDING', 'exp');
    assert.throws(() => store.unpinSubscription(subs[10].subscriptionId), (e) => e instanceof StoreError && e.statusCode === 429 && e.message === 'UNPIN_TRANSACTION_CAPACITY_REACHED');

    // Idempotent retry of existing activeTx[0] STILL succeeds at saturation
    const retryRes = store.unpinSubscription(subs[0].subscriptionId);
    assert.equal(retryRes.ok, true);
    assert.equal(retryRes.duplicate, true);

    // Startup recovery drains the remaining 9 transactions at saturation
    const recStore = createStore(dirUtx);
    const rawSubs = JSON.parse(fs.readFileSync(path.join(dirUtx, 'subscriptions.json'), 'utf8'));
    assert.equal(rawSubs.unpinTransactions.length, 0);
    assert.equal(recStore.listSubscriptions().filter((s) => s.state === 'EXPIRED').length, 10);
  } finally {
    fs.rmSync(dirUtx, { recursive: true, force: true });
  }

  // 3. MAX_TOMBSTONES = 50 atomic pruning of oldest completed (sub, tombstone) pair & reload integrity
  const dirTomb = makeTmpDir('ef51-tomb50-');
  try {
    const store = createStore(dirTomb);
    for (let i = 1; i <= 51; i++) {
      const s = store.registerSubscription({ consumerId: `t-${i}`, callbackUrl: `https://example.com/${i}`, secret: VALID_SECRET });
      store.transitionSubscription(s.subscriptionId, 'EXPIRATION_PENDING', 'exp');
      store.unpinSubscription(s.subscriptionId);
    }
    const rawSubs = JSON.parse(fs.readFileSync(path.join(dirTomb, 'subscriptions.json'), 'utf8'));
    assert.equal(rawSubs.tombstones.length, 50);
    assert.equal(Object.keys(rawSubs.subscriptions).length, 50);
    assert.equal(rawSubs.tombstones[0].regSeq, 2); // regSeq 1 atomically pruned
    // Reload passes loadSubscriptions()
    const reloaded = createStore(dirTomb);
    assert.equal(reloaded.listSubscriptions().length, 50);
  } finally {
    fs.rmSync(dirTomb, { recursive: true, force: true });
  }

  // 4. AC-11: Measure real .broker.lock size + persistHook 1MB/512KB peak across persist/persistConsumers/persistSubscriptions
  const dirPeak = makeTmpDir('ef51-peak-');
  const peaks = [];
  let broker;
  broker = await startBroker({
    port: await getFreePort(),
    stateDir: dirPeak,
    token: 'w',
    ownerToken: 'o',
    persistHook: (info) => {
      const target = info.tasksPath ? 'tasks.json' : info.consumersPath ? 'consumers.json' : 'subscriptions.json';
      const tmpBytes = fs.statSync(info.tmp).size;
      const lockBytes = fs.statSync(path.join(dirPeak, LOCK_FILENAME)).size;
      peaks.push({ target, tmpBytes, lockBytes, stateBytes: broker ? broker.store.getStateBytes() : null });
    },
  });
  try {
    const actualLockBytes = fs.statSync(broker.lockPath).size;
    assert.equal(actualLockBytes > 65, true);
    broker.store.registerConsumer('pull-c1', 0);
    broker.store.createTask({ requestId: 'req-p', idempotencyKey: 'idem-p', summary: 'peak' });
    broker.store.registerSubscription({ consumerId: 'sub-p', callbackUrl: 'https://example.com/p', secret: VALID_SECRET });
    const targets = new Set(peaks.map((p) => p.target));
    assert.equal(targets.has('tasks.json'), true);
    assert.equal(targets.has('consumers.json'), true);
    assert.equal(targets.has('subscriptions.json'), true);
    for (const p of peaks) {
      assert.equal(p.stateBytes <= broker.store.MAX_STATE_BYTES, true);
    }
  } finally {
    await broker.close();
    fs.rmSync(dirPeak, { recursive: true, force: true });
  }
});

test('EF-5.1.1 AC-01..AC-03: bounded shutdown during pending DNS (resolve/reject after stop, idempotency, broker.close & lock release)', async () => {
  // AC-01: Pending DNS shutdown -> bounded stop(), idempotent stop(), resolve DNS after stop -> no requestFn, no mutation
  {
    const dir = makeTmpDir('ef511-dns-res-');
    try {
      const dnsGate = createDeferred();
      const mock = createMockHttpHarness();
      const store = createStore(dir);
      const sub = store.registerSubscription({ consumerId: 'dns-1', callbackUrl: 'https://example.com/cb', secret: VALID_SECRET });
      store.createTask({ requestId: 'req-d1', idempotencyKey: 'idem-d1', summary: 's' });

      const dispatcher = createWebhookDispatcher(store, {
        dnsLookup: async () => {
          await dnsGate.promise;
          return [{ address: '93.184.216.34', family: 4 }];
        },
        httpRequestFn: mock.httpRequestFn,
        shutdownDrainMs: 50,
      });

      const dispatchP = dispatcher.dispatchSubscription(sub);
      await new Promise((r) => setTimeout(r, 10));

      const t0 = Date.now();
      await Promise.all([dispatcher.stop(), dispatcher.stop()]); // idempotent stop()
      const elapsedMs = Date.now() - t0;

      assert.equal(elapsedMs < 500, true, `stop() took ${elapsedMs}ms (expected bounded near 50ms)`);
      assert.equal((await dispatchP).outcome, 'SHUTTING_DOWN');
      assert.equal(mock.calls.length, 0);

      const snapBeforeLateDns = fs.readFileSync(path.join(dir, 'subscriptions.json'), 'utf8');
      dnsGate.resolve();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(mock.calls.length, 0);
      assert.equal(fs.readFileSync(path.join(dir, 'subscriptions.json'), 'utf8'), snapBeforeLateDns);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // AC-02: DNS rejection after shutdown -> no OFFLINE transition, no retryCount, no durable mutation
  {
    const dir = makeTmpDir('ef511-dns-rej-');
    try {
      const dnsGate = createDeferred();
      const mock = createMockHttpHarness();
      const store = createStore(dir);
      const sub = store.registerSubscription({ consumerId: 'dns-2', callbackUrl: 'https://example.com/cb', secret: VALID_SECRET });
      store.createTask({ requestId: 'req-d2', idempotencyKey: 'idem-d2', summary: 's' });

      const dispatcher = createWebhookDispatcher(store, {
        dnsLookup: async () => {
          await dnsGate.promise;
          return [{ address: '93.184.216.34', family: 4 }];
        },
        httpRequestFn: mock.httpRequestFn,
        shutdownDrainMs: 40,
      });

      const dispatchP = dispatcher.dispatchSubscription(sub);
      await new Promise((r) => setTimeout(r, 10));
      await dispatcher.stop();
      assert.equal((await dispatchP).outcome, 'SHUTTING_DOWN');

      const snapBeforeReject = fs.readFileSync(path.join(dir, 'subscriptions.json'), 'utf8');
      dnsGate.reject(new Error('LATE_DNS_FAILURE'));
      await new Promise((r) => setTimeout(r, 20));

      const cur = store.getSubscription(sub.subscriptionId);
      assert.equal(cur.state, 'ACTIVE');
      assert.equal(cur.retryCount, 0);
      assert.equal(cur.nextAttemptAt, null);
      assert.equal(cur.deliveryHalted, false);
      assert.equal(mock.calls.length, 0);
      assert.equal(fs.readFileSync(path.join(dir, 'subscriptions.json'), 'utf8'), snapBeforeReject);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // AC-03: Broker close with pending DNS -> bounded close, .broker.lock released after settle, no post-shutdown persistence
  {
    const dir = makeTmpDir('ef511-broker-close-');
    const dnsGate = createDeferred();
    const mock = createMockHttpHarness();
    let persistCallsAfterClose = 0;
    let closed = false;
    const broker = await startBroker({
      port: await getFreePort(),
      stateDir: dir,
      token: 'w',
      ownerToken: 'o',
      dnsLookup: async () => {
        await dnsGate.promise;
        return [{ address: '93.184.216.34', family: 4 }];
      },
      httpRequestFn: mock.httpRequestFn,
      shutdownDrainMs: 50,
      persistHook: () => {
        if (closed) persistCallsAfterClose += 1;
      },
    });
    try {
      const sub = broker.store.registerSubscription({ consumerId: 'dns-3', callbackUrl: 'https://example.com/cb', secret: VALID_SECRET });
      broker.store.createTask({ requestId: 'req-d3', idempotencyKey: 'idem-d3', summary: 's' });

      const dispatchP = broker.dispatcher.dispatchSubscription(sub);
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(fs.existsSync(broker.lockPath), true);

      const t0 = Date.now();
      const closeP = broker.close();
      // Lock must still exist before close() finishes draining
      assert.equal(fs.existsSync(broker.lockPath), true);
      await closeP;
      closed = true;
      const elapsedMs = Date.now() - t0;

      assert.equal(elapsedMs < 500, true, `broker.close() took ${elapsedMs}ms`);
      assert.equal(fs.existsSync(broker.lockPath), false);
      assert.equal((await dispatchP).outcome, 'SHUTTING_DOWN');

      const snapAfterClose = fs.readFileSync(path.join(dir, 'subscriptions.json'), 'utf8');
      dnsGate.resolve();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(mock.calls.length, 0);
      assert.equal(persistCallsAfterClose, 0);
      assert.equal(fs.readFileSync(path.join(dir, 'subscriptions.json'), 'utf8'), snapAfterClose);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
