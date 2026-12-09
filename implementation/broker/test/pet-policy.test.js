const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { startBroker } = require('../src/broker');
const { createStore } = require('../src/store');

const OWNER_TOKEN = 'own_test_policy_token_0123456789abcdef';
const WORKER_TOKEN = 'wrk_test_policy_token_0123456789abcdef';
const PET_TOKEN = 'pet_test_policy_token_0123456789abcdef';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on('error', reject);
  });
}

function brokerRequest(port, method, reqPath, token = null, bodyObj = undefined) {
  return new Promise((resolve, reject) => {
    const bodyBuf = bodyObj !== undefined ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
    const headers = {
      host: `127.0.0.1:${port}`,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(bodyBuf ? { 'content-type': 'application/json', 'content-length': bodyBuf.length } : {}),
    };
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch {}
        resolve({ statusCode: res.statusCode, json, raw });
      });
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

test('GOV-P2-4.6: Broker PET policy enforcement, persistence across restart, concurrency, and fail-closed errors', async () => {
  const stateDir = makeTempDir('gov-pet-policy-');
  const port = await getFreePort();
  let broker = await startBroker({
    port,
    stateDir,
    token: WORKER_TOKEN,
    ownerToken: OWNER_TOKEN,
    petToken: PET_TOKEN,
  });

  try {
    // Seed a task so /tasks/:id and /consumers/pet/ack have real data to query.
    const created = await brokerRequest(broker.port, 'POST', '/tasks', OWNER_TOKEN, {
      idempotencyKey: 'idem-pet-1',
      requestId: 'req-pet-1',
      summary: 'PET policy verification task',
    });
    assert.equal(created.statusCode, 201);
    const taskId = created.json.task.id;

    // 1. Default policy is enabled; Owner reads GET /policy/pet; non-owner rejected.
    const ownerPol = await brokerRequest(broker.port, 'GET', '/policy/pet', OWNER_TOKEN);
    assert.equal(ownerPol.statusCode, 200);
    assert.equal(ownerPol.json.ok, true);
    assert.equal(ownerPol.json.petEnabled, true);

    assert.equal((await brokerRequest(broker.port, 'GET', '/policy/pet', WORKER_TOKEN)).statusCode, 403);
    assert.equal((await brokerRequest(broker.port, 'GET', '/policy/pet', PET_TOKEN)).statusCode, 403);
    assert.equal((await brokerRequest(broker.port, 'POST', '/policy/pet', WORKER_TOKEN, { enabled: false })).statusCode, 403);
    assert.equal((await brokerRequest(broker.port, 'POST', '/policy/pet', PET_TOKEN, { enabled: false })).statusCode, 403);
    assert.equal((await brokerRequest(broker.port, 'GET', '/policy/pet', 'invalid_tok')).statusCode, 401);

    // 2. PET enabled: all PET read & consumer cursor paths succeed.
    assert.equal((await brokerRequest(broker.port, 'GET', '/health', PET_TOKEN)).statusCode, 200);
    assert.equal((await brokerRequest(broker.port, 'GET', '/tasks', PET_TOKEN)).statusCode, 200);
    assert.equal((await brokerRequest(broker.port, 'GET', `/tasks/${taskId}`, PET_TOKEN)).statusCode, 200);
    const evRes = await brokerRequest(broker.port, 'GET', '/events?sinceSeq=0&limit=10', PET_TOKEN);
    assert.equal(evRes.statusCode, 200);
    assert.equal((await brokerRequest(broker.port, 'POST', '/consumers/pet/ack', PET_TOKEN, { ackSeq: 1, expectedPrevSeq: 0 })).statusCode, 200);
    const resyncEnabled = await brokerRequest(broker.port, 'POST', '/consumers/pet/resync', PET_TOKEN, { snapshotSeq: 1 });
    assert.notEqual(resyncEnabled.statusCode, 403);

    // 3. Owner disables PET -> every PET path returns 403 PET_DISABLED; Owner & Worker unaffected.
    const disRes = await brokerRequest(broker.port, 'POST', '/policy/pet', OWNER_TOKEN, { enabled: false });
    assert.equal(disRes.statusCode, 200);
    assert.equal(disRes.json.petEnabled, false);
    assert.ok(disRes.json.updatedAt);

    for (const [method, reqPath, body] of [
      ['GET', '/health', undefined],
      ['GET', '/tasks', undefined],
      ['GET', `/tasks/${taskId}`, undefined],
      ['GET', '/events?sinceSeq=0&limit=10', undefined],
      ['POST', '/consumers/pet/ack', { ackSeq: 0, expectedPrevSeq: 0 }],
      ['POST', '/consumers/pet/resync', { snapshotSeq: 0 }],
      ['GET', '/subscriptions', undefined],
      ['POST', '/tasks', { requestId: 'x', summary: 'x' }],
    ]) {
      const r = await brokerRequest(broker.port, method, reqPath, PET_TOKEN, body);
      assert.equal(r.statusCode, 403, `Expected 403 for PET ${method} ${reqPath}`);
      assert.equal(r.json.code, 'PET_DISABLED', `Expected PET_DISABLED for PET ${method} ${reqPath}`);
    }

    // Invalid/missing PET credential still returns 401 even when PET is disabled.
    assert.equal((await brokerRequest(broker.port, 'GET', '/health', 'pet_wrong_token')).statusCode, 401);
    assert.equal((await brokerRequest(broker.port, 'GET', '/health', null)).statusCode, 401);

    // Owner & Worker remain unaffected.
    assert.equal((await brokerRequest(broker.port, 'GET', '/health', OWNER_TOKEN)).statusCode, 200);
    assert.equal((await brokerRequest(broker.port, 'GET', '/tasks', OWNER_TOKEN)).statusCode, 200);
    assert.equal((await brokerRequest(broker.port, 'GET', '/health', WORKER_TOKEN)).statusCode, 200);
    assert.equal((await brokerRequest(broker.port, 'GET', '/tasks', WORKER_TOKEN)).statusCode, 200);

    // 4. Policy persists across Broker restart.
    await broker.close();
    broker = await startBroker({
      port: await getFreePort(),
      stateDir,
      token: WORKER_TOKEN,
      ownerToken: OWNER_TOKEN,
      petToken: PET_TOKEN,
    });
    const polAfterRestart = await brokerRequest(broker.port, 'GET', '/policy/pet', OWNER_TOKEN);
    assert.equal(polAfterRestart.statusCode, 200);
    assert.equal(polAfterRestart.json.petEnabled, false);
    const petAfterRestart = await brokerRequest(broker.port, 'GET', '/health', PET_TOKEN);
    assert.equal(petAfterRestart.statusCode, 403);
    assert.equal(petAfterRestart.json.code, 'PET_DISABLED');

    // 5. Concurrent policy updates and PET requests never corrupt policy.json.
    await Promise.all([
      brokerRequest(broker.port, 'POST', '/policy/pet', OWNER_TOKEN, { enabled: true }),
      brokerRequest(broker.port, 'GET', '/health', PET_TOKEN),
      brokerRequest(broker.port, 'POST', '/policy/pet', OWNER_TOKEN, { enabled: false }),
      brokerRequest(broker.port, 'GET', '/tasks', PET_TOKEN),
      brokerRequest(broker.port, 'POST', '/policy/pet', OWNER_TOKEN, { enabled: true }),
    ]);
    const finalPol = await brokerRequest(broker.port, 'GET', '/policy/pet', OWNER_TOKEN);
    assert.equal(finalPol.statusCode, 200);
    assert.equal(finalPol.json.petEnabled, true);
    assert.equal((await brokerRequest(broker.port, 'GET', '/health', PET_TOKEN)).statusCode, 200);
  } finally {
    if (broker) await broker.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('GOV-P2-4.6: Store persistence failure preserves previous PET policy and corrupt policy.json fails closed', () => {
  const stateDir = makeTempDir('gov-pet-store-fail-');
  try {
    let failPolicyPersist = false;
    const store = createStore(stateDir, {
      persistHook: ({ policyPath }) => {
        if (failPolicyPersist && policyPath) {
          throw new Error('SIMULATED_DISK_FULL');
        }
      },
    });
    assert.equal(store.isPetEnabled(), true);
    store.setPetPolicy(false, 'owner');
    assert.equal(store.isPetEnabled(), false);

    failPolicyPersist = true;
    assert.throws(() => store.setPetPolicy(true, 'owner'), /SIMULATED_DISK_FULL/);
    assert.equal(store.isPetEnabled(), false, 'Failed persistence must preserve previous valid policy');

    // Corrupt policy.json must fail closed on startup rather than defaulting to enabled.
    fs.writeFileSync(path.join(stateDir, 'policy.json'), '{"schemaVersion":1,"petEnabled":"nope"}', 'utf8');
    assert.throws(() => createStore(stateDir), /Corrupt policy\.json/);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('GOV-P2-4.7-C2: Independent PET and Extension policies (4-combo matrix), cross-role isolation, and persistence', async () => {
  const stateDir = makeTempDir('gov-dual-policy-');
  const EXT_TOKEN = 'ext_test_policy_token_0123456789abcdef';
  let broker = await startBroker({
    port: await getFreePort(),
    stateDir,
    token: WORKER_TOKEN,
    ownerToken: OWNER_TOKEN,
    petToken: PET_TOKEN,
    extensionToken: EXT_TOKEN,
  });

  try {
    // Seed a task
    const created = await brokerRequest(broker.port, 'POST', '/tasks', OWNER_TOKEN, {
      idempotencyKey: 'idem-dual-1',
      requestId: 'req-dual-1',
      summary: 'Dual policy isolation task',
    });
    assert.equal(created.statusCode, 201);

    // Non-owners cannot read or mutate /policy/extension
    assert.equal((await brokerRequest(broker.port, 'GET', '/policy/extension', WORKER_TOKEN)).statusCode, 403);
    assert.equal((await brokerRequest(broker.port, 'GET', '/policy/extension', PET_TOKEN)).statusCode, 403);
    assert.equal((await brokerRequest(broker.port, 'GET', '/policy/extension', EXT_TOKEN)).statusCode, 403);
    assert.equal((await brokerRequest(broker.port, 'POST', '/policy/extension', EXT_TOKEN, { enabled: false })).statusCode, 403);

    // Extension role cannot access PET consumer endpoints even when both are enabled
    assert.equal((await brokerRequest(broker.port, 'POST', '/consumers/pet/ack', EXT_TOKEN, { ackSeq: 1, expectedPrevSeq: 0 })).statusCode, 403);
    assert.equal((await brokerRequest(broker.port, 'POST', '/consumers/pet/resync', EXT_TOKEN, { snapshotSeq: 1 })).statusCode, 403);

    // Combo 1: PET ON, EXT ON -> both succeed; /health exposes accurate flags
    const h1Ext = await brokerRequest(broker.port, 'GET', '/health', EXT_TOKEN);
    assert.equal(h1Ext.statusCode, 200);
    assert.equal(h1Ext.json.petEnabled, true);
    assert.equal(h1Ext.json.browserExtensionEnabled, true);
    assert.equal((await brokerRequest(broker.port, 'GET', '/health', PET_TOKEN)).statusCode, 200);

    // Combo 2: PET OFF, EXT ON -> PET returns 403 PET_DISABLED; EXT still succeeds and sees petEnabled=false
    await brokerRequest(broker.port, 'POST', '/policy/pet', OWNER_TOKEN, { enabled: false });
    const p2 = await brokerRequest(broker.port, 'GET', '/health', PET_TOKEN);
    assert.equal(p2.statusCode, 403);
    assert.equal(p2.json.code, 'PET_DISABLED');
    const e2 = await brokerRequest(broker.port, 'GET', '/health', EXT_TOKEN);
    assert.equal(e2.statusCode, 200);
    assert.equal(e2.json.petEnabled, false);
    assert.equal(e2.json.browserExtensionEnabled, true);

    // Combo 3: PET ON, EXT OFF -> PET succeeds; EXT returns 403 EXTENSION_DISABLED
    await brokerRequest(broker.port, 'POST', '/policy/pet', OWNER_TOKEN, { enabled: true });
    await brokerRequest(broker.port, 'POST', '/policy/extension', OWNER_TOKEN, { enabled: false });
    const p3 = await brokerRequest(broker.port, 'GET', '/health', PET_TOKEN);
    assert.equal(p3.statusCode, 200);
    assert.equal(p3.json.petEnabled, true);
    assert.equal(p3.json.browserExtensionEnabled, false);
    const e3 = await brokerRequest(broker.port, 'GET', '/health', EXT_TOKEN);
    assert.equal(e3.statusCode, 403);
    assert.equal(e3.json.code, 'EXTENSION_DISABLED');
    assert.equal((await brokerRequest(broker.port, 'GET', '/tasks', EXT_TOKEN)).json.code, 'EXTENSION_DISABLED');
    assert.equal((await brokerRequest(broker.port, 'GET', '/events', EXT_TOKEN)).json.code, 'EXTENSION_DISABLED');

    // Combo 4: PET OFF, EXT OFF -> both fail with their own specific codes; Owner & Worker unaffected
    await brokerRequest(broker.port, 'POST', '/policy/pet', OWNER_TOKEN, { enabled: false });
    assert.equal((await brokerRequest(broker.port, 'GET', '/health', PET_TOKEN)).json.code, 'PET_DISABLED');
    assert.equal((await brokerRequest(broker.port, 'GET', '/health', EXT_TOKEN)).json.code, 'EXTENSION_DISABLED');
    assert.equal((await brokerRequest(broker.port, 'GET', '/health', OWNER_TOKEN)).statusCode, 200);
    assert.equal((await brokerRequest(broker.port, 'GET', '/health', WORKER_TOKEN)).statusCode, 200);

    // Persistence across Broker restart
    await broker.close();
    broker = await startBroker({
      port: await getFreePort(),
      stateDir,
      token: WORKER_TOKEN,
      ownerToken: OWNER_TOKEN,
      petToken: PET_TOKEN,
      extensionToken: EXT_TOKEN,
    });
    assert.equal((await brokerRequest(broker.port, 'GET', '/policy/pet', OWNER_TOKEN)).json.petEnabled, false);
    assert.equal((await brokerRequest(broker.port, 'GET', '/policy/extension', OWNER_TOKEN)).json.browserExtensionEnabled, false);
    assert.equal((await brokerRequest(broker.port, 'GET', '/health', EXT_TOKEN)).json.code, 'EXTENSION_DISABLED');
  } finally {
    if (broker) await broker.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
