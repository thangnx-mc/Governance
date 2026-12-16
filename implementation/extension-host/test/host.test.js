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
  createRoleDpapiCredentialProvider,
  createDpapiCredentialProvider,
  createEnvCredentialProvider,
  createStaticTestCredentialProvider,
} = require('../src/credential-provider');
const {
  DPAPI_ENTROPY_TAG,
  ROLE_CONFIGS,
  CredentialProviderError,
  resolveRoleConfig,
  getRoleCredentialPath,
  validateRoleTokenFormat,
  tokensEqualConstantTime,
  assertPairwiseDistinctTokens,
  dpapiProtect,
  dpapiUnprotect,
  applyRestrictiveAcl,
  verifyRestrictiveAcl,
  provisionRoleCredential,
  rotateRoleCredential,
  revokeRoleCredential,
  inspectRoleCredential,
  provisionPetCredential,
  rotatePetCredential,
  revokePetCredential,
  inspectPetCredential,
} = require('../src/dpapi');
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
    assert.deepEqual([...ALLOWED_OPS].sort(), ['events.list', 'health', 'pairing.complete', 'pairing.status', 'tasks.get', 'tasks.list']);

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
    // 1. Real child process with explicitly injected env provider -> stdout has ONLY framed JSON; stderr has diagnostics; zero token leaks
    const child = spawn(
      process.execPath,
      [
        '-e',
        "const { runStdioHost } = require('./src/host'); const { createEnvCredentialProvider } = require('./src/credential-provider'); runStdioHost({ credentialProvider: createEnvCredentialProvider() }).then(() => process.exit(0));",
      ],
      {
        cwd: path.resolve(__dirname, '..'),
        env: {
          ...process.env,
          BROKER_PORT: String(port),
          BROKER_PET_TOKEN: petToken,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );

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
    const envHostScript = "const { runStdioHost } = require('./src/host'); const { createEnvCredentialProvider } = require('./src/credential-provider'); const maxIn = Number(process.env.GOVERNANCE_HOST_MAX_INBOUND_BYTES || 65536); const rawOut = Number(process.env.GOVERNANCE_HOST_MAX_OUTBOUND_BYTES); runStdioHost({ maxInboundBytes: maxIn, maxOutboundBytes: Number.isInteger(rawOut) && rawOut > 0 ? rawOut : undefined, credentialProvider: createEnvCredentialProvider() }).then(() => process.exit(0));";
    const childHigh = spawn(process.execPath, ['-e', envHostScript], {
      cwd: path.resolve(__dirname, '..'),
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

    const childLow = spawn(process.execPath, ['-e', envHostScript], {
      cwd: path.resolve(__dirname, '..'),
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

describe('GOV-P2-2.5-IMPL Windows DPAPI PET credential provisioning & lifecycle', { skip: process.platform !== 'win32' }, () => {
  let tempRoot;
  let localAppDataDir;
  let credFile;

  before(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-p2-2-5-dpapi-'));
    localAppDataDir = path.join(tempRoot, 'LocalAppData');
    credFile = path.join(localAppDataDir, 'Governance', 'credentials', 'pet-token.dpapi.json');
  });

  after(() => {
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('1 & 5 & 6: Windows DPAPI round-trip, no plaintext on disk, and strict NTFS ACL verification', async () => {
    const sample = `pet_${crypto.randomBytes(32).toString('base64url')}`;
    const cipherB64 = await dpapiProtect(sample, DPAPI_ENTROPY_TAG);
    assert.notEqual(cipherB64.includes(sample), true);
    const plain = await dpapiUnprotect(cipherB64, DPAPI_ENTROPY_TAG);
    assert.equal(plain, sample);

    // Wrong entropy fails closed
    await assert.rejects(
      () => dpapiUnprotect(cipherB64, 'Wrong.Entropy.v1'),
      (err) => err instanceof CredentialProviderError && err.code === 'CREDENTIAL_CORRUPT'
    );

    // Provision via lifecycle helper into isolated temp path
    const prov = await provisionPetCredential({ filePath: credFile });
    assert.equal(prov.ok, true);
    assert.equal(prov.operation, 'provision');
    assert.equal(prov.filePath, credFile);

    // Must not silently overwrite without explicit rotate
    await assert.rejects(
      () => provisionPetCredential({ filePath: credFile }),
      (err) => err instanceof CredentialProviderError && err.code === 'CREDENTIAL_ALREADY_EXISTS'
    );

    const diskRaw = fs.readFileSync(credFile, 'utf8');
    const diskJson = JSON.parse(diskRaw);
    assert.equal(diskJson.version, 1);
    assert.equal(diskJson.scope, 'CurrentUser');
    assert.equal(diskJson.entropyTag, DPAPI_ENTROPY_TAG);
    assert.equal(diskJson.keyId, prov.keyId);

    const provider = createDpapiCredentialProvider({ filePath: credFile });
    const decrypted = await provider.getToken();
    assert.match(decrypted, /^pet_[A-Za-z0-9_-]{32,}$/);
    assert.equal(diskRaw.includes(decrypted), false, 'Persisted file must never contain plaintext token');

    // Verify restrictive NTFS ACLs on both directory and file
    const dirAcl = await verifyRestrictiveAcl(path.dirname(credFile));
    const fileAcl = await verifyRestrictiveAcl(credFile);
    assert.equal(dirAcl.ok, true);
    assert.equal(dirAcl.protected, true);
    assert.equal(fileAcl.ok, true);
    assert.equal(fileAcl.protected, true);
  });

  test('2 & 3 & 4 & 13: missing, corrupt JSON/schema, wrong entropy fail closed without HTTP requests or worker/owner fallback', async () => {
    let httpCalled = 0;
    const spySrv = http.createServer((req, res) => {
      httpCalled += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise((resolve) => spySrv.listen(0, '127.0.0.1', resolve));
    const spyPort = spySrv.address().port;

    try {
      const missingPath = path.join(tempRoot, 'nonexistent-pet.dpapi.json');
      const hMissing = createHostHandler({
        port: spyPort,
        credentialProvider: createDpapiCredentialProvider({ filePath: missingPath }),
      });
      const rMissing = await hMissing.handleMessage({ id: 'm1', op: 'health' });
      assert.equal(rMissing.ok, false);
      assert.equal(rMissing.error.code, 'CREDENTIAL_NOT_PROVISIONED');
      assert.equal(httpCalled, 0, 'Must fail closed before issuing HTTP request');

      // Invalid JSON
      const badJsonPath = path.join(tempRoot, 'bad-json.dpapi.json');
      fs.writeFileSync(badJsonPath, '{not-json', 'utf8');
      const hBadJson = createHostHandler({
        port: spyPort,
        credentialProvider: createDpapiCredentialProvider({ filePath: badJsonPath }),
      });
      const rBadJson = await hBadJson.handleMessage({ id: 'm2', op: 'health' });
      assert.equal(rBadJson.ok, false);
      assert.equal(rBadJson.error.code, 'CREDENTIAL_CORRUPT');
      assert.equal(httpCalled, 0);

      // Invalid envelope schema
      const badSchemaPath = path.join(tempRoot, 'bad-schema.dpapi.json');
      fs.writeFileSync(badSchemaPath, JSON.stringify({ version: 2, scope: 'LocalMachine' }), 'utf8');
      const hBadSchema = createHostHandler({
        port: spyPort,
        credentialProvider: createDpapiCredentialProvider({ filePath: badSchemaPath }),
      });
      const rBadSchema = await hBadSchema.handleMessage({ id: 'm3', op: 'health' });
      assert.equal(rBadSchema.ok, false);
      assert.equal(rBadSchema.error.code, 'CREDENTIAL_CORRUPT');
      assert.equal(httpCalled, 0);

      // Host spawned with BROKER_API_TOKEN & BROKER_OWNER_TOKEN in env and no DPAPI file must never fall back
      const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'host.js')], {
        env: {
          ...process.env,
          LOCALAPPDATA: path.join(tempRoot, 'EmptyLocalAppData'),
          BROKER_PORT: String(spyPort),
          BROKER_API_TOKEN: 'tok_worker_should_never_be_used',
          BROKER_OWNER_TOKEN: 'tok_owner_should_never_be_used',
          BROKER_PET_TOKEN: 'tok_pet_env_should_be_ignored_in_prod',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const outChunks = [];
      child.stdout.on('data', (c) => outChunks.push(c));
      child.stdin.write(encodeMessage({ id: 'no-fallback', op: 'health' }));
      child.stdin.end();
      assert.equal(await new Promise((resolve) => child.once('exit', resolve)), 0);
      const frames = readAllFramesFromBuffer(Buffer.concat(outChunks));
      assert.equal(frames[0].value.ok, false);
      assert.equal(frames[0].value.error.code, 'CREDENTIAL_NOT_PROVISIONED');
      assert.equal(httpCalled, 0);
    } finally {
      await new Promise((resolve) => spySrv.close(resolve));
    }
  });

  test('7 & 8 & 9 & 10 & 11 & 12: E2E DPAPI Host + Broker startup, rotation (401->reload->200), failed rotation limit, and revocation', async () => {
    const cliPath = path.resolve(__dirname, '..', 'bin', 'manage-pet-credential.js');
    const cliProvOut = await new Promise((resolve, reject) => {
      const c = spawn(process.execPath, [cliPath, 'rotate', '--file', credFile], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      c.stdout.on('data', (d) => { out += d; });
      c.stderr.on('data', (d) => { err += d; });
      c.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`CLI failed ${code}: ${err}`))));
    });
    const cliInfo = JSON.parse(cliProvOut);
    assert.equal(cliInfo.ok, true);
    assert.equal(cliInfo.operation, 'rotate');

    const petToken1 = await createDpapiCredentialProvider({ filePath: credFile }).getToken();
    assert.equal(cliProvOut.includes(petToken1), false, 'CLI output must never print token');

    // Provision extension credential for host.js default Path A behavior (never reusing pet-token.dpapi.json)
    const roleCliPath = path.resolve(__dirname, '..', 'bin', 'manage-credential.js');
    const extCredFile = path.join(path.dirname(credFile), 'extension-token.dpapi.json');
    await new Promise((resolve, reject) => {
      const c = spawn(process.execPath, [roleCliPath, 'extension', 'provision', '--file', extCredFile], { stdio: ['ignore', 'pipe', 'pipe'] });
      let err = '';
      c.stderr.on('data', (d) => { err += d; });
      c.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Extension CLI failed ${code}: ${err}`))));
    });
    const extToken1 = await createRoleDpapiCredentialProvider('extension', { filePath: extCredFile }).getToken();

    // Start isolated Broker with petToken1 and extToken1
    const srv = require('node:net').createServer();
    let bPort;
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', () => {
      bPort = srv.address().port;
      srv.close(resolve);
    }));
    const bStateDir = path.join(tempRoot, 'broker-dpapi-state');
    const workerTok = `tok_w_${crypto.randomBytes(12).toString('hex')}`;
    const ownerTok = `tok_o_${crypto.randomBytes(12).toString('hex')}`;
    const dpapiBroker = await startBroker({
      port: bPort,
      stateDir: bStateDir,
      token: workerTok,
      ownerToken: ownerTok,
      petToken: petToken1,
      extensionToken: extToken1,
    });

    try {
      // 7 & 8: Normal Host child process (NO tokens in env) authenticates via extension DPAPI
      const hostChild = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'host.js')], {
        env: {
          ...process.env,
          LOCALAPPDATA: localAppDataDir,
          BROKER_PORT: String(bPort),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const hostOut = [];
      const hostErr = [];
      hostChild.stdout.on('data', (d) => hostOut.push(d));
      hostChild.stderr.on('data', (d) => hostErr.push(d));
      hostChild.stdin.write(encodeMessage({ id: 'dpapi-h1', op: 'health' }));
      hostChild.stdin.end();
      assert.equal(await new Promise((resolve) => hostChild.once('exit', resolve)), 0);
      const frames = readAllFramesFromBuffer(Buffer.concat(hostOut));
      assert.equal(frames[0].value.ok, true);
      assert.equal(frames[0].value.data.ok, true);
      assert.equal(Buffer.concat(hostErr).toString('utf8').includes(petToken1), false);
      assert.equal(Buffer.concat(hostErr).toString('utf8').includes(extToken1), false);

      // 12: Extension and PET tokens cannot access owner/worker-only endpoints
      for (const tok of [petToken1, extToken1]) {
        const postTaskStatus = await new Promise((resolve, reject) => {
          const req = http.request({
            hostname: '127.0.0.1',
            port: bPort,
            path: '/tasks',
            method: 'POST',
            headers: {
              Authorization: `Bearer ${tok}`,
              'Content-Type': 'application/json',
            },
          }, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          });
          req.on('error', reject);
          req.end(JSON.stringify({ idempotencyKey: 'role-forbidden' }));
        });
        assert.equal(postTaskStatus, 403);
      }
    } finally {
      await dpapiBroker.close();
    }

    // 9: Rotation: Host caches old token -> Broker switches to new token -> 401 triggers 1 reload -> 200 OK
    const sharedProvider = createDpapiCredentialProvider({ filePath: credFile });
    const cachedOld = await sharedProvider.getToken();
    assert.equal(cachedOld, petToken1);

    await rotatePetCredential({ filePath: credFile });
    const petToken2 = await createDpapiCredentialProvider({ filePath: credFile }).getToken();
    assert.notEqual(petToken2, petToken1);

    const rotBroker = await startBroker({
      port: bPort,
      stateDir: path.join(tempRoot, 'broker-rot-state'),
      token: workerTok,
      ownerToken: ownerTok,
      petToken: petToken2,
    });
    try {
      const hostHandler = createHostHandler({ port: bPort, credentialProvider: sharedProvider });
      const rRot = await hostHandler.handleMessage({ id: 'rot1', op: 'health' });
      assert.equal(rRot.ok, true);
      assert.equal(rRot.data.ok, true);
    } finally {
      await rotBroker.close();
    }

    // 10: Failed rotation does NOT cause repeated retries (at most 2 HTTP attempts: initial 401 + 1 reload retry)
    let authAttempts = 0;
    const always401Srv = http.createServer((req, res) => {
      authAttempts += 1;
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized.' }));
    });
    await new Promise((resolve) => always401Srv.listen(0, '127.0.0.1', resolve));
    try {
      const failRotHandler = createHostHandler({
        port: always401Srv.address().port,
        credentialProvider: sharedProvider,
      });
      const rFailRot = await failRotHandler.handleMessage({ id: 'rot-fail', op: 'health' });
      assert.equal(rFailRot.ok, false);
      assert.equal(rFailRot.error.code, 'UNAUTHORIZED');
      assert.equal(authAttempts, 2, 'Must retry at most once after 401 cache invalidation');
    } finally {
      await new Promise((resolve) => always401Srv.close(resolve));
    }

    // 11: Revocation causes fail-closed CREDENTIAL_NOT_PROVISIONED
    const rev = await revokePetCredential({ filePath: credFile });
    assert.equal(rev.revoked, true);
    assert.equal(rev.localFileDeleted, true);
    assert.equal(rev.serverSideRevocationRequired, true);
    const statusAfterRevoke = await inspectPetCredential({ filePath: credFile });
    assert.equal(statusAfterRevoke.status, 'CREDENTIAL_NOT_PROVISIONED');
    sharedProvider.invalidate();
    await assert.rejects(
      () => sharedProvider.getToken(),
      (err) => err instanceof CredentialProviderError && err.code === 'CREDENTIAL_NOT_PROVISIONED'
    );
  });

  test('C1-01: revocation semantics distinguish local deletion, Host cache, and Broker restart revocation', async () => {
    const revCredFile = path.join(tempRoot, 'rev-sem', 'pet-token.dpapi.json');
    await provisionPetCredential({ filePath: revCredFile });
    const provider = createDpapiCredentialProvider({ filePath: revCredFile });
    const tok = await provider.getToken();

    const srv = require('node:net').createServer();
    let rPort;
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', () => {
      rPort = srv.address().port;
      srv.close(resolve);
    }));
    const workerTok = `tok_w_${crypto.randomBytes(10).toString('hex')}`;
    const ownerTok = `tok_o_${crypto.randomBytes(10).toString('hex')}`;
    const rStateDir = path.join(tempRoot, 'broker-rev-sem');

    // 1. Existing Broker accepts the token before revocation
    let b = await startBroker({ port: rPort, stateDir: rStateDir, token: workerTok, ownerToken: ownerTok, petToken: tok });
    const cachedHost = createHostHandler({ port: rPort, credentialProvider: provider });
    const beforeDel = await cachedHost.handleMessage({ id: 'rev-1', op: 'health' });
    assert.equal(beforeDel.ok, true);

    // 2. Deleting local DPAPI file alone does NOT revoke already-running Broker or cached Host session
    const revOut = await revokePetCredential({ filePath: revCredFile });
    assert.equal(revOut.localFileDeleted, true);
    assert.equal(revOut.serverSideRevocationRequired, true);
    const afterLocalDeleteOnly = await cachedHost.handleMessage({ id: 'rev-2', op: 'health' });
    assert.equal(afterLocalDeleteOnly.ok, true, 'Running Broker and cached Host still accept in-memory token until Broker restart');

    // 3. New Host/provider without credential fails closed with CREDENTIAL_NOT_PROVISIONED
    const freshHost = createHostHandler({ port: rPort, credentialProvider: createDpapiCredentialProvider({ filePath: revCredFile }) });
    const freshRes = await freshHost.handleMessage({ id: 'rev-3', op: 'health' });
    assert.equal(freshRes.ok, false);
    assert.equal(freshRes.error.code, 'CREDENTIAL_NOT_PROVISIONED');

    // 4. Restarting Broker without PET token revokes the old token server-side (HTTP 401)
    await b.close();
    b = await startBroker({ port: rPort, stateDir: rStateDir, token: workerTok, ownerToken: ownerTok });
    try {
      const staleHostAfterRestart = createHostHandler({
        port: rPort,
        credentialProvider: createStaticTestCredentialProvider(tok),
      });
      const rejected = await staleHostAfterRestart.handleMessage({ id: 'rev-4', op: 'health' });
      assert.equal(rejected.ok, false);
      assert.equal(rejected.error.code, 'UNAUTHORIZED');
      assert.equal(rejected.error.statusCode, 401);
    } finally {
      await b.close();
    }
  });

  test('C1-03: verifyRestrictiveAcl enforces exact FullControl DACL and rejects unexpected SID, Deny rule, or reduced rights', async () => {
    const aclTestFile = path.join(tempRoot, 'acl-checks', 'pet-token.dpapi.json');
    await provisionPetCredential({ filePath: aclTestFile });
    const validRes = await verifyRestrictiveAcl(aclTestFile);
    assert.equal(validRes.ok, true);

    const runPsAcl = (psBody) => new Promise((resolve, reject) => {
      const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psBody], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let err = '';
      c.stderr.on('data', (d) => { err += d; });
      c.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err || `PS ${code}`))));
    });

    // Unexpected SID (BUILTIN\Users S-1-5-32-545)
    await runPsAcl(`
      $p = '${aclTestFile.replace(/'/g, "''")}';
      $item = Get-Item -LiteralPath $p -Force;
      $acl = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access);
      $usersSid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-545');
      $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($usersSid, [System.Security.AccessControl.FileSystemRights]::Read, [System.Security.AccessControl.AccessControlType]::Allow)));
      $item.SetAccessControl($acl);
    `);
    await assert.rejects(
      () => verifyRestrictiveAcl(aclTestFile),
      (err) => err instanceof CredentialProviderError && err.code === 'ACL_VERIFICATION_FAILED'
    );

    // Restore clean via rotate, then add unexpected Deny rule
    await rotatePetCredential({ filePath: aclTestFile });
    await runPsAcl(`
      $p = '${aclTestFile.replace(/'/g, "''")}';
      $item = Get-Item -LiteralPath $p -Force;
      $acl = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access);
      $usersSid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-545');
      $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($usersSid, [System.Security.AccessControl.FileSystemRights]::Write, [System.Security.AccessControl.AccessControlType]::Deny)));
      $item.SetAccessControl($acl);
    `);
    await assert.rejects(
      () => verifyRestrictiveAcl(aclTestFile),
      (err) => err instanceof CredentialProviderError && err.code === 'ACL_VERIFICATION_FAILED'
    );

    // Restore clean via rotate, then replace CurrentUser FullControl with Read-only (missing required FullControl)
    await rotatePetCredential({ filePath: aclTestFile });
    await runPsAcl(`
      $p = '${aclTestFile.replace(/'/g, "''")}';
      $item = Get-Item -LiteralPath $p -Force;
      $acl = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access);
      $userSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User;
      foreach ($r in @($acl.Access)) {
        if ($r.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -eq $userSid.Value) {
          [void]$acl.RemoveAccessRule($r);
        }
      }
      $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($userSid, [System.Security.AccessControl.FileSystemRights]::Read, [System.Security.AccessControl.AccessControlType]::Allow)));
      $item.SetAccessControl($acl);
    `);
    await assert.rejects(
      () => verifyRestrictiveAcl(aclTestFile),
      (err) => err instanceof CredentialProviderError && err.code === 'ACL_VERIFICATION_FAILED'
    );

    try {
      // Restore clean via rotate, then replace SYSTEM (S-1-5-18) FullControl with Read-only
      await rotatePetCredential({ filePath: aclTestFile });
      await runPsAcl(`
        $p = '${aclTestFile.replace(/'/g, "''")}';
        $item = Get-Item -LiteralPath $p -Force;
        $acl = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access);
        $sysSid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18');
        foreach ($r in @($acl.Access)) {
          if ($r.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -eq 'S-1-5-18') {
            [void]$acl.RemoveAccessRule($r);
          }
        }
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sysSid, [System.Security.AccessControl.FileSystemRights]::Read, [System.Security.AccessControl.AccessControlType]::Allow)));
        $item.SetAccessControl($acl);
      `);
      await assert.rejects(
        () => verifyRestrictiveAcl(aclTestFile),
        (err) => err instanceof CredentialProviderError && err.code === 'ACL_VERIFICATION_FAILED'
      );

      // Restore clean via rotate, then remove SYSTEM (S-1-5-18) ACE (missing SYSTEM ACE)
      await rotatePetCredential({ filePath: aclTestFile });
      await runPsAcl(`
        $p = '${aclTestFile.replace(/'/g, "''")}';
        $item = Get-Item -LiteralPath $p -Force;
        $acl = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access);
        foreach ($r in @($acl.Access)) {
          if ($r.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -eq 'S-1-5-18') {
            [void]$acl.RemoveAccessRule($r);
          }
        }
        $item.SetAccessControl($acl);
      `);
      await assert.rejects(
        () => verifyRestrictiveAcl(aclTestFile),
        (err) => err instanceof CredentialProviderError && err.code === 'ACL_VERIFICATION_FAILED'
      );

      // Restore clean via rotate, then remove CurrentUser ACE (missing CurrentUser ACE)
      await rotatePetCredential({ filePath: aclTestFile });
      await runPsAcl(`
        $p = '${aclTestFile.replace(/'/g, "''")}';
        $item = Get-Item -LiteralPath $p -Force;
        $acl = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access);
        $userSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value;
        foreach ($r in @($acl.Access)) {
          if ($r.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -eq $userSid) {
            [void]$acl.RemoveAccessRule($r);
          }
        }
        $item.SetAccessControl($acl);
      `);
      await assert.rejects(
        () => verifyRestrictiveAcl(aclTestFile),
        (err) => err instanceof CredentialProviderError && err.code === 'ACL_VERIFICATION_FAILED'
      );
    } finally {
      // Restore CurrentUser DACL (CurrentUser is owner -> WRITE_DAC) before disposing
      await applyRestrictiveAcl(aclTestFile);
      await revokePetCredential({ filePath: aclTestFile });
    }
  });

  test('C1-04: concurrent provision calls cannot both succeed or silently overwrite', async () => {
    const concFile = path.join(tempRoot, 'concurrent-prov', 'pet-token.dpapi.json');
    const results = await Promise.allSettled([
      provisionPetCredential({ filePath: concFile }),
      provisionPetCredential({ filePath: concFile }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Exactly one concurrent provision must succeed');
    assert.equal(rejected.length, 1, 'Second concurrent provision must fail');
    assert.equal(rejected[0].reason.code, 'CREDENTIAL_ALREADY_EXISTS');

    const status = await inspectPetCredential({ filePath: concFile });
    assert.equal(status.ok, true);
    assert.equal(status.keyId, fulfilled[0].value.keyId);
    const tok = await createDpapiCredentialProvider({ filePath: concFile }).getToken();
    assert.match(tok, /^pet_[A-Za-z0-9_-]{32,}$/);
  });

  test('GOV-P2-3.2: multi-role DPAPI (owner, worker, pet), role mapping, pairwise distinctness, collision retry, negative ACLs, and CLI', async () => {
    const multiDir = path.join(tempRoot, 'multi-role-store');
    const cliPath = path.resolve(__dirname, '..', 'bin', 'manage-credential.js');

    function runCli(args) {
      return new Promise((resolve, reject) => {
        const c = spawn(process.execPath, [cliPath, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        c.stdout.on('data', (d) => { out += d; });
        c.stderr.on('data', (d) => { err += d; });
        c.on('close', (code) => resolve({ code, out, err }));
        c.on('error', reject);
      });
    }

    // 1 & 2: Immutable role configs & invalid role rejection
    assert.equal(ROLE_CONFIGS.owner.fileName, 'owner-token.dpapi.json');
    assert.equal(ROLE_CONFIGS.owner.entropyTag, 'Governance.Broker.OwnerToken.v1');
    assert.equal(ROLE_CONFIGS.owner.tokenPrefix, 'own_');
    assert.equal(ROLE_CONFIGS.worker.fileName, 'worker-token.dpapi.json');
    assert.equal(ROLE_CONFIGS.worker.entropyTag, 'Governance.Broker.WorkerToken.v1');
    assert.equal(ROLE_CONFIGS.worker.tokenPrefix, 'wrk_');
    assert.equal(ROLE_CONFIGS.pet.fileName, 'pet-token.dpapi.json');
    assert.equal(ROLE_CONFIGS.pet.entropyTag, 'Governance.Broker.PetToken.v1');
    assert.equal(ROLE_CONFIGS.pet.tokenPrefix, 'pet_');
    assert.throws(() => resolveRoleConfig('admin'), (e) => e.code === 'INVALID_ROLE');

    // 6: Missing credential status
    const missOwner = await inspectRoleCredential('owner', { dir: multiDir });
    assert.equal(missOwner.ok, false);
    assert.equal(missOwner.status, 'CREDENTIAL_NOT_PROVISIONED');

    // 1, 2, 3, 10, 16: Provision all three roles via CLI (zero plaintext/ciphertext in stdout)
    for (const role of ['owner', 'worker', 'pet']) {
      const res = await runCli([role, 'provision', '--dir', multiDir]);
      assert.equal(res.code, 0, `${role} provision failed: ${res.err}`);
      const parsed = JSON.parse(res.out);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.role, role);
      assert.equal(parsed.operation, 'provision');
      assert.equal(parsed.filePath, getRoleCredentialPath(role, multiDir));
      assert.equal(res.out.includes('ciphertextBase64'), false);

      const st = await runCli([role, 'status', '--dir', multiDir]);
      assert.equal(st.code, 0);
      const stJson = JSON.parse(st.out);
      assert.equal(stJson.status, 'PROVISIONED');
      assert.equal(stJson.role, role);
      assert.equal(stJson.keyId, parsed.keyId);

      // 10: Exact ACL verification for each role file
      const aclRes = await verifyRestrictiveAcl(getRoleCredentialPath(role, multiDir));
      assert.equal(aclRes.ok, true);

      // 3 & 5: Decrypt via role provider & verify prefix + zero plaintext on disk
      const provider = createRoleDpapiCredentialProvider(role, { dir: multiDir });
      const tok = await provider.getToken();
      assert.ok(tok.startsWith(ROLE_CONFIGS[role].tokenPrefix));
      assert.equal(res.out.includes(tok), false, 'CLI must never print token');
      const rawDisk = fs.readFileSync(getRoleCredentialPath(role, multiDir), 'utf8');
      assert.equal(rawDisk.includes(tok), false, 'Disk file must never contain plaintext');
      assert.equal(JSON.parse(rawDisk).entropyTag, ROLE_CONFIGS[role].entropyTag);
    }

    // 4: Cross-role / wrong entropy rejection
    await assert.rejects(
      () => createRoleDpapiCredentialProvider('owner', { filePath: getRoleCredentialPath('worker', multiDir) }).getToken(),
      (e) => e instanceof CredentialProviderError && e.code === 'CREDENTIAL_CORRUPT'
    );

    // 7: Existing credential provisioning refusal
    await assert.rejects(
      () => provisionRoleCredential('owner', { dir: multiDir }),
      (e) => e instanceof CredentialProviderError && e.code === 'CREDENTIAL_ALREADY_EXISTS'
    );

    // 8: Rotation via CLI
    const oldOwner = await createRoleDpapiCredentialProvider('owner', { dir: multiDir }).getToken();
    const rotRes = await runCli(['owner', 'rotate', '--dir', multiDir]);
    assert.equal(rotRes.code, 0);
    const newOwner = await createRoleDpapiCredentialProvider('owner', { dir: multiDir }).getToken();
    assert.notEqual(newOwner, oldOwner);
    assert.equal(rotRes.out.includes(newOwner), false);

    // 12 & 13: Constant-time pairwise distinctness across all 3 pairs
    const oTok = await createRoleDpapiCredentialProvider('owner', { dir: multiDir }).getToken();
    const wTok = await createRoleDpapiCredentialProvider('worker', { dir: multiDir }).getToken();
    const pTok = await createRoleDpapiCredentialProvider('pet', { dir: multiDir }).getToken();
    assert.equal(tokensEqualConstantTime(oTok, oTok), true);
    assert.equal(tokensEqualConstantTime(oTok, wTok), false);
    assert.equal(tokensEqualConstantTime(oTok, pTok), false);
    assert.equal(tokensEqualConstantTime(wTok, pTok), false);
    assertPairwiseDistinctTokens({ owner: oTok, worker: wTok, pet: pTok });

    // C1-01: Exact 32-byte unpadded Base64URL (43-char suffix) format validation for all 3 roles
    for (const [role, prefix] of [['owner', 'own_'], ['worker', 'wrk_'], ['pet', 'pet_']]) {
      const validSuffix = crypto.randomBytes(32).toString('base64url');
      assert.equal(validSuffix.length, 43);
      assert.equal(validateRoleTokenFormat(role, `${prefix}${validSuffix}`), `${prefix}${validSuffix}`);

      // Too short (42 chars), too long (44 chars), padded '=', invalid chars, wrong prefix, non-string
      const wrongPrefix = role === 'owner' ? 'wrk_' : 'own_';
      for (const badTok of [
        `${prefix}${validSuffix.slice(0, 42)}`,
        `${prefix}${validSuffix}A`,
        `${prefix}${validSuffix.slice(0, 42)}=`,
        `${prefix}${'+'.repeat(43)}`,
        `${wrongPrefix}${validSuffix}`,
        null,
        12345,
        {},
      ]) {
        assert.throws(
          () => validateRoleTokenFormat(role, badTok),
          (e) => e instanceof CredentialProviderError && e.code === 'CREDENTIAL_CORRUPT'
        );
      }
    }

    // C1-02: Genuine collision retry & bounded failure across all 3 role pairs (owner/worker, owner/pet, worker/pet)
    const retryDir = path.join(tempRoot, 'collision-retry-genuine');
    await provisionRoleCredential('owner', { dir: retryDir });
    const existingOwner = await createRoleDpapiCredentialProvider('owner', { dir: retryDir }).getToken();

    // 1. Owner/Worker: attempt 1 returns existingOwner -> detected -> retries -> attempt 2 returns distinct wrk_ -> succeeds
    let owCalls = 0;
    const wRetry = await provisionRoleCredential('worker', {
      dir: retryDir,
      maxCollisionRetries: 3,
      generateTokenFn: () => {
        owCalls += 1;
        return owCalls === 1 ? existingOwner : `wrk_${crypto.randomBytes(32).toString('base64url')}`;
      },
    });
    assert.equal(wRetry.ok, true);
    assert.equal(owCalls, 2);
    const existingWorker = await createRoleDpapiCredentialProvider('worker', { dir: retryDir }).getToken();
    assert.notEqual(existingWorker, existingOwner);

    // 2. Owner/PET & Worker/PET: attempt 1 collides with existingOwner, attempt 2 collides with existingWorker, attempt 3 succeeds
    let opCalls = 0;
    const pRetry = await provisionRoleCredential('pet', {
      dir: retryDir,
      maxCollisionRetries: 4,
      generateTokenFn: () => {
        opCalls += 1;
        if (opCalls === 1) return existingOwner;
        if (opCalls === 2) return existingWorker;
        return `pet_${crypto.randomBytes(32).toString('base64url')}`;
      },
    });
    assert.equal(pRetry.ok, true);
    assert.equal(opCalls, 3);
    const existingPet = await createRoleDpapiCredentialProvider('pet', { dir: retryDir }).getToken();
    assertPairwiseDistinctTokens({ owner: existingOwner, worker: existingWorker, pet: existingPet });

    // 3. Bounded failure: every worker generation attempt returns existingOwner -> rejects with CREDENTIAL_COLLISION, no file created, owner unchanged
    const boundedDir = path.join(tempRoot, 'collision-bounded');
    await provisionRoleCredential('owner', { dir: boundedDir });
    const boundedOwner = await createRoleDpapiCredentialProvider('owner', { dir: boundedDir }).getToken();
    const ownerBeforeRaw = fs.readFileSync(getRoleCredentialPath('owner', boundedDir), 'utf8');
    let boundCalls = 0;
    await assert.rejects(
      () => provisionRoleCredential('worker', {
        dir: boundedDir,
        maxCollisionRetries: 2,
        generateTokenFn: () => {
          boundCalls += 1;
          return boundedOwner;
        },
      }),
      (e) => e instanceof CredentialProviderError && e.code === 'CREDENTIAL_COLLISION'
    );
    assert.equal(boundCalls, 2);
    assert.equal(fs.existsSync(getRoleCredentialPath('worker', boundedDir)), false, 'Failed provision must not create worker file');
    assert.equal(fs.readFileSync(getRoleCredentialPath('owner', boundedDir), 'utf8'), ownerBeforeRaw, 'Existing owner file must remain unchanged');
    assert.equal(fs.existsSync(path.join(boundedDir, '.credentials.lock')), false, 'Failed operation must not leave store lock');

    // 15: Fail-closed when another existing role credential is corrupt
    const corruptSiblingDir = path.join(tempRoot, 'corrupt-sibling');
    fs.mkdirSync(corruptSiblingDir, { recursive: true });
    fs.writeFileSync(getRoleCredentialPath('pet', corruptSiblingDir), '{corrupt-json', 'utf8');
    await assert.rejects(
      () => provisionRoleCredential('owner', { dir: corruptSiblingDir }),
      (e) => e instanceof CredentialProviderError && e.code === 'CREDENTIAL_CORRUPT'
    );

    // 11: Additional negative ACL cases: unprotected DACL and duplicate ACE
    const extraAclFile = getRoleCredentialPath('worker', multiDir);
    const runPs = (psBody) => new Promise((resolve, reject) => {
      const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psBody], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let err = '';
      c.stderr.on('data', (d) => { err += d; });
      c.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err || `PS ${code}`))));
    });
    // Unprotected DACL (SetAccessRuleProtection($false, $true))
    await runPs(`
      $p = '${extraAclFile.replace(/'/g, "''")}';
      $item = Get-Item -LiteralPath $p -Force;
      $acl = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access);
      $acl.SetAccessRuleProtection($false, $true);
      $item.SetAccessControl($acl);
    `);
    await assert.rejects(
      () => verifyRestrictiveAcl(extraAclFile),
      (e) => e instanceof CredentialProviderError && e.code === 'ACL_VERIFICATION_FAILED'
    );

    // Restore clean ACL via rotate, then test duplicate/extra rule (e.g., Read rule alongside FullControl for CurrentUser)
    await rotateRoleCredential('worker', { dir: multiDir });
    await runPs(`
      $p = '${extraAclFile.replace(/'/g, "''")}';
      $item = Get-Item -LiteralPath $p -Force;
      $acl = $item.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access);
      $userSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User;
      $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($userSid, [System.Security.AccessControl.FileSystemRights]::Read, [System.Security.AccessControl.AccessControlType]::Deny)));
      $item.SetAccessControl($acl);
    `);
    await assert.rejects(
      () => verifyRestrictiveAcl(extraAclFile),
      (e) => e instanceof CredentialProviderError && e.code === 'ACL_VERIFICATION_FAILED'
    );
    await rotateRoleCredential('worker', { dir: multiDir });

    // 16: Revocation semantics via CLI
    const revCli = await runCli(['owner', 'revoke', '--dir', multiDir]);
    assert.equal(revCli.code, 0);
    const revJson = JSON.parse(revCli.out);
    assert.equal(revJson.localFileDeleted, true);
    assert.equal(revJson.serverSideRevocationRequired, true);
    assert.match(revJson.note, /restarted/i);
  });

  test('C1-03: cross-role store lock serializes concurrent provisioning/rotation and cleans up on failure', async () => {
    const concDir = path.join(tempRoot, 'cross-role-concurrency');

    // 1. Concurrent Owner + Worker provisioning
    const [rOwner, rWorker] = await Promise.all([
      provisionRoleCredential('owner', { dir: concDir }),
      provisionRoleCredential('worker', { dir: concDir }),
    ]);
    assert.equal(rOwner.ok, true);
    assert.equal(rWorker.ok, true);
    assert.equal(fs.existsSync(path.join(concDir, '.credentials.lock')), false);

    // 2. Concurrent Worker (already exists -> test Pet + Owner rotate, or Worker + Pet provision in fresh dir)
    const concDir2 = path.join(tempRoot, 'cross-role-wp');
    const [rW2, rP2] = await Promise.all([
      provisionRoleCredential('worker', { dir: concDir2 }),
      provisionRoleCredential('pet', { dir: concDir2 }),
    ]);
    assert.equal(rW2.ok, true);
    assert.equal(rP2.ok, true);

    // Provision PET in concDir, then run concurrent rotations of all 3 roles
    await provisionRoleCredential('pet', { dir: concDir });
    const [rotO, rotW, rotP] = await Promise.all([
      rotateRoleCredential('owner', { dir: concDir }),
      rotateRoleCredential('worker', { dir: concDir }),
      rotateRoleCredential('pet', { dir: concDir }),
    ]);
    assert.equal(rotO.ok, true);
    assert.equal(rotW.ok, true);
    assert.equal(rotP.ok, true);
    assert.equal(fs.existsSync(path.join(concDir, '.credentials.lock')), false);

    const oFinal = await createRoleDpapiCredentialProvider('owner', { dir: concDir }).getToken();
    const wFinal = await createRoleDpapiCredentialProvider('worker', { dir: concDir }).getToken();
    const pFinal = await createRoleDpapiCredentialProvider('pet', { dir: concDir }).getToken();
    assertPairwiseDistinctTokens({ owner: oFinal, worker: wFinal, pet: pFinal });

    // 3. Pre-existing live lock held by another caller fails closed with CREDENTIAL_LOCK_TIMEOUT without removing lock
    const lockFile = path.join(concDir, '.credentials.lock');
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, external: true }), 'utf8');
    try {
      await assert.rejects(
        () => rotateRoleCredential('owner', { dir: concDir, lockTimeoutMs: 120 }),
        (e) => e instanceof CredentialProviderError && e.code === 'CREDENTIAL_LOCK_TIMEOUT'
      );
      assert.equal(fs.existsSync(lockFile), true, 'Must never silently remove an existing lock');
    } finally {
      fs.unlinkSync(lockFile);
    }
  });
});

test('GOV-P2-4.6: host.js propagates PET_DISABLED (403) across health, tasks.list, and events.list', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-host-pet-disabled-'));
  const { startBroker } = require('../../broker/src/broker');
  const netMod = require('node:net');
  const port = await new Promise((resolve, reject) => {
    const srv = netMod.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close((e) => (e ? reject(e) : resolve(p)));
    });
    srv.on('error', reject);
  });
  const broker = await startBroker({
    port,
    stateDir,
    token: 'wrk_host_test_token_0123456789abcdef',
    ownerToken: 'own_host_test_token_0123456789abcdef',
    petToken: 'pet_host_test_token_0123456789abcdef',
  });
  try {
    broker.store.setPetPolicy(false, 'owner');
    const { handleMessage } = createHostHandler({
      port: broker.port,
      credentialProvider: { getToken: async () => 'pet_host_test_token_0123456789abcdef' },
    });
    for (const op of ['health', 'tasks.list', 'events.list']) {
      const res = await handleMessage({ id: op, op });
      assert.equal(res.ok, false);
      assert.equal(res.error.code, 'PET_DISABLED');
    assert.equal(res.error.statusCode, 403);
    }
  } finally {
    await broker.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('GOV-P2-4.7-C2: host.js propagates EXTENSION_DISABLED (403) across health, tasks.list, and events.list', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-host-ext-disabled-'));
  const { startBroker } = require('../../broker/src/broker');
  const netMod = require('node:net');
  const port = await new Promise((resolve, reject) => {
    const srv = netMod.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close((e) => (e ? reject(e) : resolve(p)));
    });
    srv.on('error', reject);
  });
  const broker = await startBroker({
    port,
    stateDir,
    token: 'wrk_host_ext_token_0123456789abcdef',
    ownerToken: 'own_host_ext_token_0123456789abcdef',
    petToken: 'pet_host_ext_token_0123456789abcdef',
    extensionToken: 'ext_host_ext_token_0123456789abcdef',
  });
  try {
    broker.store.setExtensionPolicy(false, 'owner');
    const { handleMessage } = createHostHandler({
      port: broker.port,
      credentialProvider: { role: 'extension', getToken: async () => 'ext_host_ext_token_0123456789abcdef' },
    });
    for (const op of ['health', 'tasks.list', 'events.list']) {
      const res = await handleMessage({ id: op, op });
      assert.equal(res.ok, false);
      assert.equal(res.error.code, 'EXTENSION_DISABLED');
      assert.equal(res.error.statusCode, 403);
    }
  } finally {
    await broker.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('GOV-P2-4.7-C2-R1-C5: runStdioHost refreshes CONNECTED presence while stdin stays open and clears it on close', async () => {
  const { PassThrough } = require('node:stream');
  const { PAIRING_STATES } = require('../src/browser-pairing');
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();

  let touchCount = 0;
  let clearCount = 0;
  let lastTouchPhase = null;
  let pairedOk = true;
  const mockPairingStore = {
    async resolveBrowserStatus() {
      return {
        pairingState: pairedOk ? PAIRING_STATES.PAIRED_OFFLINE : PAIRING_STATES.UNPAIRED,
      };
    },
    async verifyCallerPairing() {
      return pairedOk
        ? { ok: true, pairingState: PAIRING_STATES.PAIRED_CONNECTED }
        : { ok: false, code: 'BROWSER_NOT_PAIRED', pairingState: PAIRING_STATES.UNPAIRED };
    },
    async touchPresence({ phase }) {
      touchCount += 1;
      lastTouchPhase = phase;
    },
    async clearPresence() {
      clearCount += 1;
    },
  };

  const hostPromise = runStdioHost({
    stdin,
    stdout,
    stderr,
    pairingStore: mockPairingStore,
    callerIdentity: {
      mode: 'browser',
      browserId: 'edge',
      extensionId: 'oedbgdahjdbpahemcfnmjcleccdhlgpi',
      browserPid: 12345,
    },
    presenceKeepaliveMs: 40,
    brokerClient: {
      requestGet: async () => ({ data: { ok: true, paused: false, count: 0, petEnabled: true, browserExtensionEnabled: true } }),
    },
  });

  stdin.write(encodeMessage({ id: 'ps-1', op: 'pairing.status' }));
  await new Promise((r) => setTimeout(r, 170));

  assert.ok(touchCount >= 3, `Expected keepalive to refresh presence while idle (got ${touchCount})`);
  assert.equal(lastTouchPhase, 'CONNECTED');

  // Revoking pairing stops keepalive refreshes (fail-closed)
  pairedOk = false;
  const countBeforeRevoke = touchCount;
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(touchCount, countBeforeRevoke, 'Keepalive must stop when pairing is no longer valid');

  stdin.end();
  await hostPromise;
  assert.equal(clearCount, 1, 'Presence must be cleared on stdin close');
});
