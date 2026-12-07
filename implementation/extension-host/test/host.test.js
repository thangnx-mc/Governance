const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');

const { startBroker } = require('../../broker/src/broker');
const {
  DEFAULT_MAX_INBOUND_BYTES,
  CHROMIUM_MAX_OUTBOUND_BYTES,
  FramingError,
  resolveMaxOutboundBytes,
  encodeMessage,
  createFrameDecoder,
} = require('../src/framing');
const {
  createEnvCredentialProvider,
  createStaticTestCredentialProvider,
} = require('../src/credential-provider');
const { createBrokerClient, redactText } = require('../src/broker-client');
const {
  ALLOWED_OPS,
  validateRequest,
  createHostHandler,
  runStdioHost,
} = require('../src/host');

function readAllFramesFromBuffer(buf) {
  const decoder = createFrameDecoder({ maxInboundBytes: 1024 * 1024 });
  const frames = decoder.push(buf);
  assert.equal(decoder.hasPendingBytes(), false, 'stdout must not contain unframed trailing bytes');
  return frames;
}

describe('extension-host Native Messaging framing', () => {
  test('AC-02: encodes and decodes 4-byte UInt32LE length-prefixed JSON frames (single, split, multi)', () => {
    const f1 = encodeMessage({ id: 1, op: 'health' });
    const f2 = encodeMessage({ id: 'two', op: 'tasks.list' });
    assert.equal(f1.readUInt32LE(0), f1.length - 4);

    // Combined buffer -> 2 frames
    const combined = Buffer.concat([f1, f2]);
    const dec1 = createFrameDecoder();
    const out1 = dec1.push(combined);
    assert.equal(out1.length, 2);
    assert.deepEqual(out1[0], { ok: true, value: { id: 1, op: 'health' } });
    assert.deepEqual(out1[1], { ok: true, value: { id: 'two', op: 'tasks.list' } });
    assert.equal(dec1.hasPendingBytes(), false);

    // Split across arbitrary chunk boundaries
    const dec2 = createFrameDecoder();
    assert.equal(dec2.push(f1.subarray(0, 2)).length, 0);
    assert.equal(dec2.hasPendingBytes(), true);
    assert.equal(dec2.push(f1.subarray(2, 7)).length, 0);
    const out2 = dec2.push(f1.subarray(7));
    assert.equal(out2.length, 1);
    assert.deepEqual(out2[0].value, { id: 1, op: 'health' });
    assert.equal(dec2.hasPendingBytes(), false);
  });

  test('AC-03: rejects zero-length, oversized, malformed JSON, non-object JSON, and oversized outbound frames', () => {
    const dec = createFrameDecoder({ maxInboundBytes: 64 });

    const zeroLen = Buffer.alloc(4);
    zeroLen.writeUInt32LE(0, 0);
    const rZero = dec.push(zeroLen);
    assert.equal(rZero[0].ok, false);
    assert.equal(rZero[0].error.code, 'EMPTY_FRAME');

    const badJsonPayload = Buffer.from('{bad', 'utf8');
    const badJsonHdr = Buffer.alloc(4);
    badJsonHdr.writeUInt32LE(badJsonPayload.length, 0);
    const rBadJson = dec.push(Buffer.concat([badJsonHdr, badJsonPayload]));
    assert.equal(rBadJson[0].ok, false);
    assert.equal(rBadJson[0].error.code, 'INVALID_JSON');

    const arrPayload = Buffer.from('[1,2,3]', 'utf8');
    const arrHdr = Buffer.alloc(4);
    arrHdr.writeUInt32LE(arrPayload.length, 0);
    const rArr = dec.push(Buffer.concat([arrHdr, arrPayload]));
    assert.equal(rArr[0].ok, false);
    assert.equal(rArr[0].error.code, 'INVALID_MESSAGE');

    const tooBigHdr = Buffer.alloc(4);
    tooBigHdr.writeUInt32LE(DEFAULT_MAX_INBOUND_BYTES + 1, 0);
    const rTooBig = dec.push(tooBigHdr);
    assert.equal(rTooBig[0].ok, false);
    assert.equal(rTooBig[0].fatal, true);
    assert.equal(rTooBig[0].error.code, 'INBOUND_TOO_LARGE');

    assert.throws(
      () => encodeMessage({ big: 'x'.repeat(100) }, 32),
      (err) => err instanceof FramingError && err.code === 'OUTBOUND_TOO_LARGE'
    );
  });
});

describe('extension-host credential provider & validation', () => {
  test('AC-08: credential provider abstraction reads ephemeral env/static tokens and redacts sensitive strings', () => {
    const pEnv = createEnvCredentialProvider({ envVar: 'TEST_PET_TOK', env: { TEST_PET_TOK: '  tok_abc  ' } });
    assert.equal(pEnv.source, 'env:TEST_PET_TOK');
    assert.equal(pEnv.getToken(), 'tok_abc');

    const pMissing = createEnvCredentialProvider({ envVar: 'TEST_PET_TOK', env: {} });
    assert.equal(pMissing.getToken(), null);

    const pStatic = createStaticTestCredentialProvider('tok_static');
    assert.equal(pStatic.source, 'static-test');
    assert.equal(pStatic.getToken(), 'tok_static');

    assert.equal(redactText('Bearer tok_secret_123 whsec_abc sk-12345'), '[REDACTED] [REDACTED] [REDACTED]');
  });

  test('AC-06 & AC-12: strict allowlist blocks mutations, pet cursor endpoints, and arbitrary URL/path/header/command fields', () => {
    assert.deepEqual([...ALLOWED_OPS].sort(), ['events.list', 'health', 'tasks.get', 'tasks.list']);

    for (const blockedOp of [
      'consumers.ack',
      'consumers.resync',
      'tasks.create',
      'tasks.claim',
      'tasks.approve',
      'tasks.abort',
      'tasks.cancel',
      'tasks.fail',
      'tasks.result',
      'tasks.heartbeat',
      'pause',
      'subscriptions',
    ]) {
      assert.throws(() => validateRequest({ id: 1, op: blockedOp }), (e) => e.code === 'UNKNOWN_OPERATION');
    }

    for (const badMsg of [
      { id: 1, op: 'health', url: 'http://example.com' },
      { id: 1, op: 'health', headers: { Cookie: 'x' } },
      { id: 1, op: 'health', command: 'cmd.exe' },
      { id: 1, op: 'health', params: { extra: 1 } },
      { id: 1, op: 'tasks.get', params: {} },
      { id: 1, op: 'tasks.get', params: { taskId: '../secrets' } },
      { id: 1, op: 'tasks.get', params: { taskId: 'tsk-1?foo=bar' } },
      { id: 1, op: 'tasks.get', params: { taskId: 'http://127.0.0.1:5761/tasks' } },
      { id: 1, op: 'events.list', params: { sinceSeq: -1 } },
      { id: 1, op: 'events.list', params: { limit: 501 } },
      { id: 1, op: 'events.list', params: { path: '/pause' } },
    ]) {
      assert.throws(() => validateRequest(badMsg));
    }

    assert.equal(validateRequest({ id: 1, op: 'tasks.get', params: { taskId: 'tsk-abc_123' } }).path, '/tasks/tsk-abc_123');
    assert.equal(validateRequest({ id: 2, op: 'events.list', params: { sinceSeq: 3, limit: 20 } }).path, '/events?sinceSeq=3&limit=20');
  });
});

describe('extension-host <-> isolated Broker integration', () => {
  let tempDir;
  let broker;
  let port;
  let ownerToken;
  let workerToken;
  let petToken;
  let seededTaskId;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-p2-2-1-test-'));
    const srv = require('node:net').createServer();
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', () => {
      port = srv.address().port;
      srv.close(resolve);
    }));

    ownerToken = `tok_o_${crypto.randomBytes(10).toString('hex')}`;
    workerToken = `tok_w_${crypto.randomBytes(10).toString('hex')}`;
    petToken = `tok_p_${crypto.randomBytes(10).toString('hex')}`;

    broker = await startBroker({
      port,
      stateDir: path.join(tempDir, 'state'),
      token: workerToken,
      ownerToken,
      petToken,
    });

    const created = broker.store.createTask({ idempotencyKey: 'p221-seed-1', summary: 'seed read-only test' });
    seededTaskId = created.id;
  });

  after(async () => {
    if (broker) await broker.close();
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('AC-05 & AC-06: pet role succeeds on allowlisted read operations', async () => {
    const handler = createHostHandler({
      port,
      credentialProvider: createStaticTestCredentialProvider(petToken),
    });

    const h = await handler.handleMessage({ id: 'h1', op: 'health' });
    assert.equal(h.ok, true);
    assert.equal(h.data.ok, true);
    assert.equal(h.data.paused, false);
    assert.equal(h.data.count, 1);

    const list = await handler.handleMessage({ id: 't1', op: 'tasks.list' });
    assert.equal(list.ok, true);
    assert.equal(list.data.tasks.length, 1);
    assert.equal(list.data.tasks[0].id, seededTaskId);

    const one = await handler.handleMessage({ id: 't2', op: 'tasks.get', params: { taskId: seededTaskId } });
    assert.equal(one.ok, true);
    assert.equal(one.data.task.id, seededTaskId);

    const evts = await handler.handleMessage({ id: 'e1', op: 'events.list', params: { sinceSeq: 0, limit: 10 } });
    assert.equal(evts.ok, true);
    assert.ok(Array.isArray(evts.data.events));
    assert.ok(evts.data.events.length >= 1);
  });

  test('AC-04 & AC-07 & AC-10: child process stdio separation, invalid token 401, 404, and Broker unavailable', async () => {
    // 1. Real child process with valid petToken -> stdout has ONLY framed JSON; stderr has diagnostics; zero token leaks
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'host.js')], {
      env: {
        ...process.env,
        BROKER_PORT: String(port),
        BROKER_PET_TOKEN: petToken,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    child.stdout.on('data', (c) => stdoutChunks.push(c));
    child.stderr.on('data', (c) => stderrChunks.push(c));

    child.stdin.write(encodeMessage({ id: 1, op: 'health' }));
    child.stdin.write(encodeMessage({ id: 2, op: 'tasks.get', params: { taskId: 'tsk-nonexistent' } }));
    child.stdin.write(encodeMessage({ id: 3, op: 'consumers.ack' }));
    // Incomplete trailing frame on EOF to test safe shutdown without crash
    const partial = Buffer.alloc(4);
    partial.writeUInt32LE(20, 0);
    child.stdin.write(partial);
    child.stdin.end();

    const exitCode = await new Promise((resolve) => child.once('exit', resolve));
    assert.equal(exitCode, 0);

    const stdoutBuf = Buffer.concat(stdoutChunks);
    const stderrTxt = Buffer.concat(stderrChunks).toString('utf8');
    assert.equal(stdoutBuf.includes(petToken), false, 'stdout must never leak token');
    assert.equal(stderrTxt.includes(petToken), false, 'stderr must never leak token');
    assert.match(stderrTxt, /incomplete Native Messaging frame/);

    const frames = readAllFramesFromBuffer(stdoutBuf);
    assert.equal(frames.length, 3);
    assert.equal(frames[0].value.ok, true);
    assert.equal(frames[0].value.id, 1);
    assert.equal(frames[1].value.ok, false);
    assert.equal(frames[1].value.error.code, 'NOT_FOUND');
    assert.equal(frames[1].value.error.statusCode, 404);
    assert.equal(frames[2].value.ok, false);
    assert.equal(frames[2].value.error.code, 'UNKNOWN_OPERATION');

    // 2. Invalid / missing token -> UNAUTHORIZED (401)
    const badAuthHandler = createHostHandler({
      port,
      credentialProvider: createStaticTestCredentialProvider('tok_wrong'),
    });
    const r401 = await badAuthHandler.handleMessage({ id: 'bad', op: 'health' });
    assert.equal(r401.ok, false);
    assert.equal(r401.error.code, 'UNAUTHORIZED');
    assert.equal(r401.error.statusCode, 401);

    // 3. Broker unavailable -> BROKER_UNAVAILABLE
    const unusedSrv = require('node:net').createServer();
    let closedPort;
    await new Promise((resolve) => unusedSrv.listen(0, '127.0.0.1', () => {
      closedPort = unusedSrv.address().port;
      unusedSrv.close(resolve);
    }));
    const downHandler = createHostHandler({
      port: closedPort,
      credentialProvider: createStaticTestCredentialProvider(petToken),
    });
    const rDown = await downHandler.handleMessage({ id: 'down', op: 'health' });
    assert.equal(rDown.ok, false);
    assert.equal(rDown.error.code, 'BROKER_UNAVAILABLE');
  });

  test('AC-10: handles invalid Broker JSON, oversized Broker response, and timeout cleanly', async () => {
    const mockSrv = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('not-json');
      } else if (req.url === '/tasks') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ pad: 'x'.repeat(2048) }));
      } else {
        // Deliberately hang for timeout test
      }
    });
    await new Promise((resolve) => mockSrv.listen(0, '127.0.0.1', resolve));
    const mockPort = mockSrv.address().port;

    try {
      const client = createBrokerClient({
        port: mockPort,
        timeoutMs: 80,
        maxResponseBytes: 256,
        credentialProvider: createStaticTestCredentialProvider('tok_mock'),
      });
      const handler = createHostHandler({ brokerClient: client });

      const rBadJson = await handler.handleMessage({ id: 1, op: 'health' });
      assert.equal(rBadJson.ok, false);
      assert.equal(rBadJson.error.code, 'INVALID_BROKER_RESPONSE');

      const rTooBig = await handler.handleMessage({ id: 2, op: 'tasks.list' });
      assert.equal(rTooBig.ok, false);
      assert.equal(rTooBig.error.code, 'RESPONSE_TOO_LARGE');

      const rTimeout = await handler.handleMessage({ id: 3, op: 'events.list' });
      assert.equal(rTimeout.ok, false);
      assert.equal(rTimeout.error.code, 'BROKER_TIMEOUT');
    } finally {
      await new Promise((resolve) => mockSrv.close(resolve));
    }
  });

  test('AC-04: runStdioHost handles broken stdout pipe without crashing', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    stdout.destroy(Object.assign(new Error('broken pipe'), { code: 'EPIPE' }));

    const runPromise = runStdioHost({
      stdin,
      stdout,
      stderr,
      port,
      credentialProvider: createStaticTestCredentialProvider(petToken),
    });
    stdin.write(encodeMessage({ id: 1, op: 'health' }));
    stdin.end();
    await runPromise;
  });

  test('AC-C1-01 & AC-C1-02 & AC-C1-03: enforces immutable 1 MB outbound ceiling across encodeMessage, runStdioHost, and env config', async () => {
    assert.equal(CHROMIUM_MAX_OUTBOUND_BYTES, 1024 * 1024);
    assert.equal(resolveMaxOutboundBytes(2 * 1024 * 1024), CHROMIUM_MAX_OUTBOUND_BYTES);
    assert.equal(resolveMaxOutboundBytes(1024), 1024);

    // 1. Within configured limit succeeds (both small custom limit and exact 1 MB ceiling)
    const smallOk = encodeMessage({ ok: true }, 64);
    assert.equal(smallOk.readUInt32LE(0) <= 64, true);

    const overhead = Buffer.byteLength('{"pad":""}', 'utf8');
    const exact1MbObj = { pad: 'a'.repeat(CHROMIUM_MAX_OUTBOUND_BYTES - overhead) };
    const exactFrame = encodeMessage(exact1MbObj, 2 * 1024 * 1024);
    assert.equal(exactFrame.readUInt32LE(0), CHROMIUM_MAX_OUTBOUND_BYTES);

    // 2. Exceeding 1 MB fails even when caller supplies a larger limit (2 MB)
    const over1MbObj = { pad: 'a'.repeat(CHROMIUM_MAX_OUTBOUND_BYTES - overhead + 1) };
    assert.throws(
      () => encodeMessage(over1MbObj, 2 * 1024 * 1024),
      (err) => err instanceof FramingError && err.code === 'OUTBOUND_TOO_LARGE'
    );

    // 3. runStdioHost cannot emit an outbound frame exceeding 1 MB even if maxOutboundBytes > 1 MB
    const mockSrv = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(over1MbObj));
    });
    await new Promise((resolve) => mockSrv.listen(0, '127.0.0.1', resolve));
    const mockPort = mockSrv.address().port;
    try {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const outChunks = [];
      stdout.on('data', (c) => outChunks.push(c));

      const runPromise = runStdioHost({
        stdin,
        stdout,
        stderr,
        port: mockPort,
        maxOutboundBytes: 2 * 1024 * 1024,
        maxResponseBytes: 2 * 1024 * 1024,
        credentialProvider: createStaticTestCredentialProvider('tok_mock'),
      });
      stdin.write(encodeMessage({ id: 'over1mb', op: 'tasks.list' }));
      stdin.end();
      await runPromise;

      const outBuf = Buffer.concat(outChunks);
      const payloadLen = outBuf.readUInt32LE(0);
      assert.equal(payloadLen <= CHROMIUM_MAX_OUTBOUND_BYTES, true);
      const frames = readAllFramesFromBuffer(outBuf);
      assert.equal(frames.length, 1);
      assert.equal(frames[0].value.ok, false);
      assert.equal(frames[0].value.id, 'over1mb');
      assert.equal(frames[0].value.error.code, 'OUTBOUND_TOO_LARGE');
    } finally {
      await new Promise((resolve) => mockSrv.close(resolve));
    }

    // 4. Env config above 1 MB clamps cleanly and normal responses still succeed; env below 1 MB reduces limit
    const childHigh = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'host.js')], {
      env: {
        ...process.env,
        BROKER_PORT: String(port),
        BROKER_PET_TOKEN: petToken,
        GOVERNANCE_HOST_MAX_OUTBOUND_BYTES: String(2 * 1024 * 1024),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const highOut = [];
    childHigh.stdout.on('data', (c) => highOut.push(c));
    childHigh.stdin.write(encodeMessage({ id: 'env-high', op: 'health' }));
    childHigh.stdin.end();
    assert.equal(await new Promise((resolve) => childHigh.once('exit', resolve)), 0);
    const highFrames = readAllFramesFromBuffer(Buffer.concat(highOut));
    assert.equal(highFrames[0].value.ok, true);

    const childLow = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'host.js')], {
      env: {
        ...process.env,
        BROKER_PORT: String(port),
        BROKER_PET_TOKEN: petToken,
        GOVERNANCE_HOST_MAX_OUTBOUND_BYTES: '150',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lowOut = [];
    childLow.stdout.on('data', (c) => lowOut.push(c));
    childLow.stdin.write(encodeMessage({ id: 'env-low', op: 'events.list' }));
    childLow.stdin.end();
    assert.equal(await new Promise((resolve) => childLow.once('exit', resolve)), 0);
    const lowFrames = readAllFramesFromBuffer(Buffer.concat(lowOut));
    assert.equal(lowFrames.length, 1);
    assert.equal(lowFrames[0].value.ok, false);
    assert.equal(lowFrames[0].value.error.code, 'OUTBOUND_TOO_LARGE');
  });

  test('AC-C1-04: maps Broker HTTP 403 to FORBIDDEN without exposing credentials or false success', async () => {
    const mock403Srv = http.createServer((req, res) => {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden for role; Bearer tok_secret_403_test' }));
    });
    await new Promise((resolve) => mock403Srv.listen(0, '127.0.0.1', resolve));
    const mockPort = mock403Srv.address().port;
    try {
      const handler = createHostHandler({
        port: mockPort,
        credentialProvider: createStaticTestCredentialProvider('tok_mock_403'),
      });
      const res = await handler.handleMessage({ id: 'f403', op: 'health' });
      assert.equal(res.ok, false);
      assert.equal(res.data, undefined);
      assert.equal(res.error.code, 'FORBIDDEN');
      assert.equal(res.error.statusCode, 403);
      assert.equal(res.error.message.includes('tok_secret_403_test'), false);
      assert.equal(res.error.message.includes('[REDACTED]'), true);
    } finally {
      await new Promise((resolve) => mock403Srv.close(resolve));
    }
  });
});

describe('extension-host Chrome & Edge manifest templates', () => {
  test('AC-09: Chrome and Edge manifests are valid JSON, use placeholder IDs, and target the same Host launcher', () => {
    const manifestsDir = path.resolve(__dirname, '..', 'manifests');
    const chromePath = path.join(manifestsDir, 'com.governance.broker_bridge.chrome.json');
    const edgePath = path.join(manifestsDir, 'com.governance.broker_bridge.edge.json');
    const launcherPath = path.resolve(__dirname, '..', 'bin', 'governance-broker-host.cmd');

    assert.equal(fs.existsSync(launcherPath), true);

    const chrome = JSON.parse(fs.readFileSync(chromePath, 'utf8'));
    const edge = JSON.parse(fs.readFileSync(edgePath, 'utf8'));

    for (const [label, m] of [['chrome', chrome], ['edge', edge]]) {
      assert.equal(m.name, 'com.governance.broker_bridge', `${label} name mismatch`);
      assert.equal(m.type, 'stdio', `${label} type must be stdio`);
      assert.equal(m.path, '..\\bin\\governance-broker-host.cmd', `${label} must reference shared launcher`);
      assert.ok(Array.isArray(m.allowed_origins) && m.allowed_origins.length === 1);
      assert.match(m.allowed_origins[0], /^chrome-extension:\/\/REPLACE_WITH_PINNED_.*_EXTENSION_ID\/$/);
      assert.match(m.description, /TEMPLATE ONLY/);
    }
    assert.equal(chrome.path, edge.path);
  });
});
