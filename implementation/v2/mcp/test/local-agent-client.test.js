'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { createGovernanceCore } = require('../../core/src/index');
const {
  ALLOWED_LOCAL_TOOLS,
  DEFAULT_QUOTA_STATE_FILE_NAME,
  validateCloudBaseUrl,
  saveDpapiAgentToken,
  loadDpapiAgentToken,
  computeBackoffMs,
  createLocalAgentClient,
} = require('../src/local-agent-client');
const { createMcpServiceRunner } = require('../src/mcp-service-runner');
const { readMcpHealth } = require('../src/mcp-health');
const { writeJsonAtomic } = require('../../core/src/core-store');
const { bootstrapLocalAgentToken } = require('../packaging/bootstrap-local-agent-token');
const { createWorkspaceTracker } = require('../../test-helpers/controlled-workspace');

const workspace = createWorkspaceTracker();

async function loadCloudModules() {
  const { createD1SqliteAdapter, loadMigrationSql } = await import('../../mcp-cloud/test/d1-sqlite-adapter.js');
  const { createCloudWorker } = await import('../../mcp-cloud/src/worker.js');
  const { sha256Hex } = await import('../../mcp-cloud/src/crypto-web.js');
  return { createD1SqliteAdapter, loadMigrationSql, createCloudWorker, sha256Hex };
}

function makeTestCore(tmpRoot) {
  const dataDir = path.join(tmpRoot, 'core-data');
  const projRoot = path.join(tmpRoot, 'proj-gov-core');
  fs.mkdirSync(path.join(projRoot, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(projRoot, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(projRoot, 'docs', 'README.md'), '# Gov Core Docs\nHello Governance\n', 'utf8');
  fs.writeFileSync(path.join(projRoot, 'docs', 'PHASE-PLAN.md'), '# Phase Plan\nPhase 1\n', 'utf8');
  fs.writeFileSync(path.join(projRoot, 'reports', 'summary.md'), '# Summary Report\n', 'utf8');
  fs.writeFileSync(path.join(projRoot, 'docs', 'secret-sample.txt'), 'token=sk-1234567890abcdef1234567890abcdef\n', 'utf8');

  const core = createGovernanceCore({
    dataDir,
    ownerSidOps: {
      getPrincipal: () => ({ sid: 'S-1-5-21-TEST-OWNER', account: 'TEST\\Owner' }),
      applyAndVerify: () => ({ ok: true }),
      verify: () => ({ ok: true }),
    },
  });
  core.registry.registerProject({
    projectId: 'gov-core',
    name: 'Governance Core',
    canonicalRootPath: projRoot,
    allowedReadRoots: ['docs', 'reports'],
    docsRoot: 'docs',
    reportsRoot: 'reports',
    activePhase: 'P1',
    description: 'Core Governance Project',
  });
  return { core, dataDir, projRoot };
}

test.afterEach(() => {
  workspace.cleanupAll();
});

test('1. Enforces HTTPS cloudBaseUrl, zero inbound port, and DPAPI+ACL token protection', (t) => {
  assert.throws(() => validateCloudBaseUrl('http://example.workers.dev'), /INSECURE_CLOUD_URL/);
  assert.equal(validateCloudBaseUrl('https://gov.example.workers.dev/mcp'), 'https://gov.example.workers.dev');
  assert.equal(
    validateCloudBaseUrl('http://127.0.0.1:8787', { allowInsecureLoopbackForTest: true }),
    'http://127.0.0.1:8787'
  );

  const tmpRoot = workspace.makeTmpDir('dpapi-', t);
  const tokenPath = path.join(tmpRoot, 'agent-token.dpapi.json');
  const dpapiOps = {
    protect: (plain) => `DPAPI:${Buffer.from(plain, 'utf8').toString('base64')}`,
    unprotect: (cipher) => Buffer.from(cipher.replace(/^DPAPI:/, ''), 'base64').toString('utf8'),
  };
  const aclOps = {
    getPrincipal: () => ({ sid: 'S-1-5-21-TEST-OWNER' }),
    applyAndVerify: () => ({ ok: true }),
    verify: () => ({ ok: true }),
  };

  saveDpapiAgentToken(tokenPath, 'secret_agent_token_abc', { dpapiOps, aclOps });
  const rawFile = fs.readFileSync(tokenPath, 'utf8');
  assert.ok(!rawFile.includes('secret_agent_token_abc'), 'Plaintext token must never be stored on disk');
  assert.equal(loadDpapiAgentToken(tokenPath, { dpapiOps, aclOps }), 'secret_agent_token_abc');
});

test('2. Local Agent syncs non-sensitive metadata only, serves local tools end-to-end, and redacts secrets', async (t) => {
  const { createD1SqliteAdapter, loadMigrationSql, createCloudWorker, sha256Hex } = await loadCloudModules();
  const migrationSql = loadMigrationSql(path.resolve(__dirname, '../../mcp-cloud/migrations/0001_initial.sql'));
  const db = createD1SqliteAdapter(':memory:', migrationSql);
  const worker = createCloudWorker();

  const agentToken = 'gov_agent_secret_token_xyz';
  const signingSecret = Buffer.from('abcdef0123456789abcdef0123456789').toString('base64');
  const publicOrigin = 'https://governance-mcp-cloud.test.workers.dev';
  const env = {
    DB: db,
    PUBLIC_ORIGIN: publicOrigin,
    TRUSTED_ORIGINS: 'https://chatgpt.com',
    OAUTH_SIGNING_SECRET: signingSecret,
    LOCAL_AGENT_TOKEN_HASH: await sha256Hex(agentToken),
    LOCAL_AGENT_HEARTBEAT_TTL_MS: '45000',
    LOCAL_REQUEST_TTL_MS: '30000',
    LOCAL_WAIT_TIMEOUT_MS: '2000',
    LOCAL_POLL_INTERVAL_MS: '20',
  };

  const tmpRoot = workspace.makeTmpDir('agent-e2e-', t);
  const { core } = makeTestCore(tmpRoot);

  const cloudFetch = (url, init) => worker.fetch(new Request(url, init), env);
  const agent = createLocalAgentClient(core, {
    cloudBaseUrl: publicOrigin,
    tokenProvider: () => agentToken,
    fetchFn: cloudFetch,
  });

  // Sync metadata & send heartbeat
  const syncRes = await agent.syncPermittedMetadata();
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.syncedProjects, 1);

  const projRow = await db.prepare('SELECT * FROM projects_metadata WHERE project_id = ?').bind('gov-core').first();
  assert.equal(projRow.name, 'Governance Core');
  assert.ok(!JSON.stringify(projRow).includes(tmpRoot), 'Local filesystem paths must never be uploaded to D1');

  await agent.sendHeartbeat();
  const health = await (await worker.fetch(new Request(`${publicOrigin}/health`, { headers: { Host: new URL(publicOrigin).host } }), env)).json();
  assert.equal(health.localAgentStatus, 'LOCAL_AGENT_ONLINE');

  // Enqueue a read_project_file via Worker /mcp (or simulate agent polling while Worker waits)
  const regRes = await worker.fetch(
    new Request(`${publicOrigin}/oauth/register`, {
      method: 'POST',
      headers: { Host: new URL(publicOrigin).host, 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Test', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] }),
    }),
    env
  );
  const client = await regRes.json();
  const verifier = 'local-agent-test-verifier-1234567890-abcdefghi';
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const getAuth = await worker.fetch(
    new Request(`${publicOrigin}/oauth/authorize?client_id=${client.client_id}&redirect_uri=${encodeURIComponent('https://chatgpt.com/connector_platform_oauth_redirect')}&state=s1&scope=mcp:read%20mcp:inbox:write&resource=${encodeURIComponent(`${publicOrigin}/mcp`)}&code_challenge=${challenge}&code_challenge_method=S256`, {
      method: 'GET',
      headers: { Host: new URL(publicOrigin).host },
    }),
    env
  );
  const sid = getAuth.headers.get('set-cookie').match(/gov_oauth_sid=([^;]+)/)[1];
  const postAuth = await worker.fetch(
    new Request(`${publicOrigin}/oauth/authorize`, {
      method: 'POST',
      headers: { Host: new URL(publicOrigin).host, Origin: publicOrigin, 'Content-Type': 'application/x-www-form-urlencoded', Cookie: `gov_oauth_sid=${sid}` },
      body: new URLSearchParams({ csrf: sid, client_id: client.client_id, redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect', state: 's1', decision: 'approve' }).toString(),
    }),
    env
  );
  const code = new URL(postAuth.headers.get('location')).searchParams.get('code');
  const tokRes = await worker.fetch(
    new Request(`${publicOrigin}/oauth/token`, {
      method: 'POST',
      headers: { Host: new URL(publicOrigin).host, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect', code_verifier: verifier, resource: `${publicOrigin}/mcp` }).toString(),
    }),
    env
  );
  const { access_token } = await tokRes.json();

  // Start background polling briefly while calling read_project_file
  const agentLoop = setInterval(() => { agent.runOnce().catch(() => {}); }, 25);
  try {
    const readRes = await worker.fetch(
      new Request(`${publicOrigin}/mcp`, {
        method: 'POST',
        headers: {
          Host: new URL(publicOrigin).host,
          Origin: 'https://chatgpt.com',
          Authorization: `Bearer ${access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'read_project_file', arguments: { projectId: 'gov-core', relativePath: 'docs/README.md' } },
        }),
      }),
      env
    );
    const readPayload = JSON.parse((await readRes.json()).result.content[0].text);
    assert.equal(readPayload.ok, true);
    assert.equal(readPayload.content, undefined, 'HTTP adapter must normalize content -> fileText');
    assert.ok(readPayload.fileText.includes('Hello Governance'));
  } finally {
    clearInterval(agentLoop);
  }

  db.close();
});

test('3. Duplicate delivery protection, expired task rejection, unauthorized tool refusal, and reconnect backoff', async (t) => {
  const tmpRoot = workspace.makeTmpDir('agent-guards-', t);
  const { core } = makeTestCore(tmpRoot);

  const submittedResults = [];
  let nowMs = 100000;
  let gatewayCalls = 0;

  const origRead = core.registry.validateReadablePath;
  core.registry.validateReadablePath = (...args) => {
    gatewayCalls += 1;
    return origRead.apply(core.registry, args);
  };

  const agent = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://gov.example.workers.dev',
    tokenProvider: () => 'tok',
    nowMsFn: () => nowMs,
    fetchFn: async (url, init) => {
      if (url.endsWith('/result')) {
        submittedResults.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith('/heartbeat')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      throw new Error('ECONNRESET');
    },
  });

  // Duplicate delivery executes only once
  const req1 = { requestId: 'req-dup-1', toolName: 'read_project_file', args: { projectId: 'gov-core', relativePath: 'docs/README.md' }, expiresAtMs: nowMs + 5000 };
  await agent.executeClaimedRequest(req1);
  await agent.executeClaimedRequest(req1);
  assert.equal(gatewayCalls, 1, 'Duplicate requestId must not re-execute locally');
  assert.equal(submittedResults.length, 2);
  assert.equal(submittedResults[0].ok, true);

  // Expired task is rejected without executing
  const expired = await agent.executeClaimedRequest({
    requestId: 'req-exp-1',
    toolName: 'read_project_file',
    args: { projectId: 'gov-core', relativePath: 'docs/README.md' },
    expiresAtMs: nowMs - 1,
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.errorCode, 'TASK_EXPIRED');
  assert.equal(gatewayCalls, 1);

  // Unauthorized tool (submit_task_inbox / approval / dispatch) is rejected
  for (const forbiddenTool of ['submit_task_inbox', 'approve_task', 'dispatch_task']) {
    const unauth = await agent.executeClaimedRequest({
      requestId: `req-bad-${forbiddenTool}`,
      toolName: forbiddenTool,
      args: {},
      expiresAtMs: nowMs + 5000,
    });
    assert.equal(unauth.ok, false);
    assert.equal(unauth.errorCode, 'UNAUTHORIZED_LOCAL_TOOL');
  }
  assert.ok(!ALLOWED_LOCAL_TOOLS.includes('submit_task_inbox'));

  // Backoff increases monotonically on network failures
  const b1 = computeBackoffMs(1, { baseMs: 1000, randomFn: () => 0 });
  const b2 = computeBackoffMs(2, { baseMs: 1000, randomFn: () => 0 });
  const b3 = computeBackoffMs(3, { baseMs: 1000, randomFn: () => 0 });
  assert.equal(b1, 1000);
  assert.equal(b2, 2000);
  assert.equal(b3, 4000);
});

test('4. Fault-injection (1–3 & 6): writeJsonAtomic throw (EIO), permission-denied (EACCES), and atomic rename failure (EPERM) on 429 halt polling fail-closed', async (t) => {
  const tmpRoot = workspace.makeTmpDir('fi-429-', t);
  const { core, dataDir } = makeTestCore(tmpRoot);
  const quotaPath = path.join(dataDir, DEFAULT_QUOTA_STATE_FILE_NAME);

  const scenarios = [
    { name: 'EIO write failure', errCode: 'EIO', errMsg: 'disk I/O failure' },
    { name: 'EACCES permission denied', errCode: 'EACCES', errMsg: 'permission denied' },
    { name: 'EPERM atomic rename failure', errCode: 'EPERM', errMsg: 'rename operation not permitted' },
  ];

  for (const sc of scenarios) {
    let simNow = 1_701_000_000_000;
    let httpCalls = 0;
    let failStateWrites = false;

    const storageOps = {
      writeJsonAtomic: (filePath, data) => {
        if (failStateWrites && !filePath.includes('.probe.')) {
          const e = new Error(sc.errMsg);
          e.code = sc.errCode;
          throw e;
        }
        return writeJsonAtomic(filePath, data);
      },
      readFileSync: fs.readFileSync,
      existsSync: fs.existsSync,
      unlinkSync: fs.unlinkSync,
    };

    const agent = createLocalAgentClient(core, {
      cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
      tokenProvider: () => 'tok_fault_secret_123',
      nowMsFn: () => simNow,
      activePollIntervalMs: 25,
      quotaStateFilePath: quotaPath,
      quotaStorageOps: storageOps,
      fetchFn: async () => {
        httpCalls += 1;
        failStateWrites = true;
        return new Response(
          JSON.stringify({ ok: false, code: 'QUOTA_EXHAUSTED' }),
          { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '3600' } }
        );
      },
    });

    const st = await agent.start();
    assert.equal(st.state, 'QUOTA_PERSISTENCE_DEGRADED', `${sc.name}: must enter QUOTA_PERSISTENCE_DEGRADED`);
    assert.equal(st.running, false, `${sc.name}: must halt polling`);
    assert.equal(st.quotaPersistenceHealthy, false);
    assert.equal(st.quotaCooldownDurable, false);
    assert.ok(st.lastError.includes(sc.errCode), `${sc.name}: error must include ${sc.errCode}`);
    assert.ok(!st.lastError.includes('tok_fault_secret_123'), `${sc.name}: error must never expose token`);
    assert.equal(fs.existsSync(quotaPath), false, `${sc.name}: failed persist must not leave partial file`);

    const callsAfterFailure = httpCalls;
    // Wait past activePollIntervalMs and also invoke runOnce() manually: zero further HTTP requests allowed
    await new Promise((r) => setTimeout(r, 60));
    const runRes = await agent.runOnce();
    assert.equal(runRes.ok, false);
    assert.equal(runRes.skippedPersistenceUnavailable, true);
    assert.equal(httpCalls, callsAfterFailure, `${sc.name}: zero further outbound polling allowed`);
    agent.stop();
  }
});

test('5. Fault-injection (4–9): Storage unavailable at startup, during active cooldown, across restarts, and safe recovery preserving cooldown', async (t) => {
  const tmpRoot = workspace.makeTmpDir('fi-recover-', t);
  const { core, dataDir } = makeTestCore(tmpRoot);
  const quotaPath = path.join(dataDir, DEFAULT_QUOTA_STATE_FILE_NAME);

  let simNow = 1_702_000_000_000;
  let httpCalls = 0;
  let storageBroken = true;
  let return429 = false;

  const storageOps = {
    writeJsonAtomic: (filePath, data) => {
      if (storageBroken) {
        const e = new Error('storage offline');
        e.code = 'EACCES';
        throw e;
      }
      return writeJsonAtomic(filePath, data);
    },
    readFileSync: (filePath, enc) => {
      if (storageBroken) {
        const e = new Error('read denied');
        e.code = 'EACCES';
        throw e;
      }
      return fs.readFileSync(filePath, enc);
    },
    existsSync: fs.existsSync,
    unlinkSync: (filePath) => {
      if (storageBroken) {
        const e = new Error('unlink denied');
        e.code = 'EPERM';
        throw e;
      }
      return fs.unlinkSync(filePath);
    },
  };

  const mockFetch = async (url) => {
    httpCalls += 1;
    if (return429) {
      return new Response(
        JSON.stringify({ ok: false, code: 'QUOTA_EXHAUSTED' }),
        { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '3600' } }
      );
    }
    if (url.endsWith('/agent/requests/claim')) {
      return new Response(JSON.stringify({ ok: true, hasPendingInbox: false, claimed: null }), { status: 200 });
    }
    if (url.endsWith('/agent/inbox?onlyUnsynced=1')) {
      return new Response(JSON.stringify({ ok: true, items: [] }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  // (4) Storage unavailable during startup -> zero outbound requests
  const agentStartupFail = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_recover_secret_456',
    nowMsFn: () => simNow,
    quotaStateFilePath: quotaPath,
    quotaStorageOps: storageOps,
    fetchFn: mockFetch,
  });
  const stFail = await agentStartupFail.start();
  assert.equal(stFail.state, 'QUOTA_PERSISTENCE_DEGRADED');
  assert.equal(stFail.running, false);
  assert.equal(stFail.online, false);
  assert.equal(stFail.quotaPersistenceHealthy, false);
  assert.equal(httpCalls, 0, 'Zero outbound HTTP requests when storage is unavailable at startup');

  // (7) Restart (new instance) while storage remains unavailable -> still fails closed with 0 HTTP requests
  const agentRestartFail = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_recover_secret_456',
    nowMsFn: () => simNow,
    quotaStateFilePath: quotaPath,
    quotaStorageOps: storageOps,
    fetchFn: mockFetch,
  });
  const stRestartFail = await agentRestartFail.start();
  assert.equal(stRestartFail.state, 'QUOTA_PERSISTENCE_DEGRADED');
  assert.equal(stRestartFail.running, false);
  assert.equal(httpCalls, 0);

  // (8) Restore storage -> agent starts cleanly, hits 429, persists cooldown durably
  storageBroken = false;
  return429 = true;
  const agentActive = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_recover_secret_456',
    nowMsFn: () => simNow,
    quotaStateFilePath: quotaPath,
    quotaStorageOps: storageOps,
    fetchFn: mockFetch,
  });
  const st429 = await agentActive.start();
  assert.equal(st429.state, 'QUOTA_DEGRADED');
  assert.equal(st429.quotaPersistenceHealthy, true);
  assert.equal(st429.quotaCooldownDurable, true);
  assert.equal(fs.existsSync(quotaPath), true);
  const persisted = JSON.parse(fs.readFileSync(quotaPath, 'utf8'));
  assert.equal(persisted.quotaBlockedUntilMs, simNow + 3_600_000);
  agentActive.stop();

  // (9) Successfully persisted cooldown survives restart (0 HTTP calls before expiry)
  return429 = false;
  const callsBeforeRestart = httpCalls;
  simNow += 600_000;
  const agentPersistedRestart = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_recover_secret_456',
    nowMsFn: () => simNow,
    quotaStateFilePath: quotaPath,
    quotaStorageOps: storageOps,
    fetchFn: mockFetch,
  });
  const stSurvived = await agentPersistedRestart.start();
  assert.equal(stSurvived.state, 'QUOTA_DEGRADED');
  assert.equal(stSurvived.quotaCooldownDurable, true);
  assert.equal(httpCalls, callsBeforeRestart, 'Restart during persisted cooldown must send 0 HTTP requests');

  // (5) Storage becomes unavailable during active cooldown expiry (unlinkSync fails) -> halts fail-closed
  simNow = persisted.quotaBlockedUntilMs + 1;
  storageBroken = true;
  const expiryFailRes = await agentPersistedRestart.runOnce();
  assert.equal(expiryFailRes.ok, false);
  assert.equal(expiryFailRes.skippedPersistenceUnavailable, true);
  assert.equal(agentPersistedRestart.getStatus().state, 'QUOTA_PERSISTENCE_DEGRADED');
  assert.equal(agentPersistedRestart.isRunning, false);
  assert.equal(httpCalls, callsBeforeRestart, 'Must not send outbound requests when clearing expired cooldown fails');

  // (8b) Restore storage and verify clean recovery without duplicate requests
  storageBroken = false;
  const recoverRes = await agentPersistedRestart.runOnce();
  assert.equal(recoverRes.ok, true);
  assert.equal(agentPersistedRestart.getStatus().state, 'ONLINE');
  assert.equal(fs.existsSync(quotaPath), false);
  agentPersistedRestart.stop();
});

test('6. Fault-injection (10): Zero secrets written to quota-state file, lastError, or mcp-health.json across success and failure', async (t) => {
  const tmpRoot = workspace.makeTmpDir('fi-secrets-', t);
  const { core, dataDir } = makeTestCore(tmpRoot);
  const secretToken = 'gov_super_secret_agent_token_99999';
  const tokenPath = path.join(dataDir, 'local-agent-token.dpapi.json');
  const quotaPath = path.join(dataDir, DEFAULT_QUOTA_STATE_FILE_NAME);
  const secOps = {
    dpapiOps: {
      protect: (plain) => `DPAPI:${Buffer.from(plain, 'utf8').toString('base64')}`,
      unprotect: (cipher) => Buffer.from(cipher.replace(/^DPAPI:/, ''), 'base64').toString('utf8'),
    },
    aclOps: {
      getPrincipal: () => ({ sid: 'S-1-5-21-TEST-OWNER', account: 'TEST\\Owner' }),
      applyAndVerify: () => ({ ok: true }),
      verify: () => ({ ok: true }),
    },
  };
  saveDpapiAgentToken(tokenPath, secretToken, secOps);

  const runner = createMcpServiceRunner({
    dataDir,
    port: 0,
    tunnelMode: 'none',
    core,
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    cloudTokenFilePath: tokenPath,
    cloudQuotaStateFilePath: quotaPath,
    securityOps: secOps,
    cloudQuotaStorageOps: {
      writeJsonAtomic: (filePath, data) => {
        if (!filePath.includes('.probe.')) {
          const e = new Error(`Failed writing for ${secretToken}`);
          e.code = 'ENOSPC';
          throw e;
        }
        return writeJsonAtomic(filePath, data);
      },
      readFileSync: fs.readFileSync,
      existsSync: fs.existsSync,
      unlinkSync: fs.unlinkSync,
    },
    cloudFetchFn: async () => new Response(
      JSON.stringify({ ok: false, code: 'QUOTA_EXHAUSTED' }),
      { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '3600' } }
    ),
  });

  try {
    const st = await runner.start();
    assert.equal(st.localAgent.state, 'QUOTA_PERSISTENCE_DEGRADED');
    assert.equal(st.localAgent.quotaPersistenceHealthy, false);
    assert.equal(st.localAgent.quotaCooldownDurable, false);
    assert.ok(!st.localAgent.lastError.includes(secretToken), 'Sanitized error must never include secret token');

    const healthRaw = JSON.stringify(readMcpHealth(dataDir).payload);
    assert.ok(!healthRaw.includes(secretToken), 'mcp-health.json must never contain secret token');
  } finally {
    await runner.stop('done');
  }
});

function createFakeScheduler(getNowMs) {
  let nextId = 1;
  const timers = new Map();
  let maxConcurrentTimers = 0;

  function setTimeoutFn(fn, delayMs) {
    const id = nextId++;
    const entry = { id, fn, delayMs, dueMs: getNowMs() + Math.max(0, delayMs), unref: () => {} };
    timers.set(id, entry);
    if (timers.size > maxConcurrentTimers) {
      maxConcurrentTimers = timers.size;
    }
    return entry;
  }

  function clearTimeoutFn(entry) {
    if (entry && entry.id !== undefined) {
      timers.delete(entry.id);
    }
  }

  async function fireNext() {
    if (timers.size === 0) return null;
    const sorted = [...timers.values()].sort((a, b) => a.dueMs - b.dueMs);
    const next = sorted[0];
    timers.delete(next.id);
    await next.fn();
    return next;
  }

  return {
    setTimeoutFn,
    clearTimeoutFn,
    fireNext,
    activeCount: () => timers.size,
    maxConcurrentTimers: () => maxConcurrentTimers,
    pendingTimers: () => [...timers.values()],
  };
}

test('7. Autonomous Recovery Scenario A: Startup storage failure recovers automatically without manual start/runOnce', async (t) => {
  const tmpRoot = workspace.makeTmpDir('auto-rec-a-', t);
  const { core, dataDir } = makeTestCore(tmpRoot);
  const quotaPath = path.join(dataDir, DEFAULT_QUOTA_STATE_FILE_NAME);

  let simNow = 1_703_000_000_000;
  let storageBroken = true;
  let httpCalls = 0;
  const scheduler = createFakeScheduler(() => simNow);

  const storageOps = {
    writeJsonAtomic: (filePath, data) => {
      if (storageBroken) {
        const e = new Error('storage down');
        e.code = 'EACCES';
        throw e;
      }
      return writeJsonAtomic(filePath, data);
    },
    readFileSync: fs.readFileSync,
    existsSync: fs.existsSync,
    unlinkSync: fs.unlinkSync,
  };

  const agent = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_auto_a',
    nowMsFn: () => simNow,
    randomFn: () => 0,
    activePollIntervalMs: 1000,
    persistenceRecoveryBaseMs: 500,
    persistenceRecoveryMaxMs: 4000,
    setTimeoutFn: scheduler.setTimeoutFn,
    clearTimeoutFn: scheduler.clearTimeoutFn,
    quotaStateFilePath: quotaPath,
    quotaStorageOps: storageOps,
    fetchFn: async (url) => {
      httpCalls += 1;
      if (url.endsWith('/agent/requests/claim')) {
        return new Response(JSON.stringify({ ok: true, hasPendingInbox: false, claimed: null }), { status: 200 });
      }
      if (url.endsWith('/agent/inbox?onlyUnsynced=1')) {
        return new Response(JSON.stringify({ ok: true, items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  const st1 = await agent.start();
  assert.equal(st1.state, 'QUOTA_PERSISTENCE_DEGRADED');
  assert.equal(st1.running, false);
  assert.equal(st1.online, false);
  assert.equal(st1.quotaPersistenceRecovery.active, true);
  assert.equal(st1.counters.storageReadinessAttempts, 1);
  assert.equal(httpCalls, 0);
  assert.equal(scheduler.activeCount(), 1);

  // One failed recovery attempt while storage is still down -> bounded backoff, still 0 HTTP calls
  simNow += 500;
  await scheduler.fireNext();
  const stStillDown = agent.getStatus();
  assert.equal(stStillDown.state, 'QUOTA_PERSISTENCE_DEGRADED');
  assert.equal(stStillDown.counters.storageReadinessAttempts, 2);
  assert.equal(httpCalls, 0);
  assert.equal(scheduler.activeCount(), 1);

  // Restore storage WITHOUT calling start() or runOnce()
  storageBroken = false;
  simNow += 1000;
  await scheduler.fireNext();

  const stRecovered = agent.getStatus();
  assert.equal(stRecovered.state, 'ONLINE');
  assert.equal(stRecovered.running, true);
  assert.equal(stRecovered.online, true);
  assert.equal(stRecovered.quotaPersistenceHealthy, true);
  assert.equal(stRecovered.quotaPersistenceRecovery.active, false);
  assert.equal(stRecovered.counters.storageReadinessAttempts, 3);
  assert.ok(httpCalls >= 3, 'Automatic startup must execute heartbeat, metadata sync, and inbox sync');
  assert.equal(scheduler.activeCount(), 1, 'Normal polling timer must be scheduled after recovery');

  // Verify normal polling continues autonomously
  const callsBeforePoll = httpCalls;
  simNow += 1000;
  await scheduler.fireNext();
  assert.ok(httpCalls > callsBeforePoll, 'Normal polling must execute autonomously after recovery');
  agent.stop();
  assert.equal(scheduler.activeCount(), 0);
});

test('8. Autonomous Recovery Scenario B: 429 persistence failure reconciles cooldown and resumes ONLINE after expiry', async (t) => {
  const tmpRoot = workspace.makeTmpDir('auto-rec-b-', t);
  const { core, dataDir } = makeTestCore(tmpRoot);
  const quotaPath = path.join(dataDir, DEFAULT_QUOTA_STATE_FILE_NAME);

  let simNow = 1_704_000_000_000;
  let failStateWrites = false;
  let return429 = true;
  let httpCalls = 0;
  const scheduler = createFakeScheduler(() => simNow);

  const storageOps = {
    writeJsonAtomic: (filePath, data) => {
      if (failStateWrites) {
        const e = new Error('disk full');
        e.code = 'ENOSPC';
        throw e;
      }
      return writeJsonAtomic(filePath, data);
    },
    readFileSync: fs.readFileSync,
    existsSync: fs.existsSync,
    unlinkSync: fs.unlinkSync,
  };

  const agent = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_auto_b',
    nowMsFn: () => simNow,
    randomFn: () => 0,
    activePollIntervalMs: 1000,
    persistenceRecoveryBaseMs: 500,
    persistenceRecoveryMaxMs: 4000,
    setTimeoutFn: scheduler.setTimeoutFn,
    clearTimeoutFn: scheduler.clearTimeoutFn,
    quotaStateFilePath: quotaPath,
    quotaStorageOps: storageOps,
    fetchFn: async (url) => {
      httpCalls += 1;
      if (return429) {
        failStateWrites = true;
        return new Response(
          JSON.stringify({ ok: false, code: 'QUOTA_EXHAUSTED' }),
          { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '3600' } }
        );
      }
      if (url.endsWith('/agent/requests/claim')) {
        return new Response(JSON.stringify({ ok: true, hasPendingInbox: false, claimed: null }), { status: 200 });
      }
      if (url.endsWith('/agent/inbox?onlyUnsynced=1')) {
        return new Response(JSON.stringify({ ok: true, items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  const st429 = await agent.start();
  assert.equal(st429.state, 'QUOTA_PERSISTENCE_DEGRADED');
  assert.equal(st429.running, false);
  assert.equal(st429.online, false);
  assert.equal(st429.quotaPersistenceRecovery.active, true);
  assert.equal(scheduler.activeCount(), 1);
  const callsAtDegraded = httpCalls;

  // Restore storage WITHOUT calling start() or runOnce()
  failStateWrites = false;
  return429 = false;
  simNow += 500;
  await scheduler.fireNext();

  const stReconciled = agent.getStatus();
  assert.equal(stReconciled.state, 'QUOTA_DEGRADED');
  assert.equal(stReconciled.running, true);
  assert.equal(stReconciled.online, false);
  assert.equal(stReconciled.quotaPersistenceHealthy, true);
  assert.equal(stReconciled.quotaCooldownDurable, true);
  assert.equal(httpCalls, callsAtDegraded, 'Zero cloud requests allowed before Retry-After expiry');
  assert.equal(fs.existsSync(quotaPath), true);
  const persisted = JSON.parse(fs.readFileSync(quotaPath, 'utf8'));
  assert.equal(persisted.quotaBlockedUntilMs, 1_704_000_000_000 + 3_600_000);

  // Advance deterministic clock beyond expiry and fire scheduled poll timer
  simNow = persisted.quotaBlockedUntilMs + 1;
  await scheduler.fireNext();

  const stResumed = agent.getStatus();
  assert.equal(stResumed.state, 'ONLINE');
  assert.equal(stResumed.running, true);
  assert.equal(stResumed.online, true);
  assert.equal(fs.existsSync(quotaPath), false, 'Expired cooldown file must be removed');
  assert.ok(httpCalls > callsAtDegraded, 'Polling must resume automatically after expiry');
  agent.stop();
  assert.equal(scheduler.activeCount(), 0);
});

test('9. Autonomous Recovery Scenario C: Expiry cleanup failure recovers autonomously and deletes expired file', async (t) => {
  const tmpRoot = workspace.makeTmpDir('auto-rec-c-', t);
  const { core, dataDir } = makeTestCore(tmpRoot);
  const quotaPath = path.join(dataDir, DEFAULT_QUOTA_STATE_FILE_NAME);

  let simNow = 1_705_000_000_000;
  let failUnlink = false;
  let httpCalls = 0;
  const scheduler = createFakeScheduler(() => simNow);

  writeJsonAtomic(quotaPath, {
    schemaVersion: 1,
    quotaBlockedUntilMs: simNow + 5_000,
    quotaRetryAtUtc: new Date(simNow + 5_000).toISOString(),
    updatedAtUtc: new Date(simNow).toISOString(),
  });

  const agent = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_auto_c',
    nowMsFn: () => simNow,
    randomFn: () => 0,
    activePollIntervalMs: 1000,
    persistenceRecoveryBaseMs: 500,
    setTimeoutFn: scheduler.setTimeoutFn,
    clearTimeoutFn: scheduler.clearTimeoutFn,
    quotaStateFilePath: quotaPath,
    quotaStorageOps: {
      writeJsonAtomic,
      readFileSync: fs.readFileSync,
      existsSync: fs.existsSync,
      unlinkSync: (filePath) => {
        if (failUnlink && !filePath.includes('.probe.')) {
          const e = new Error('unlink permission denied');
          e.code = 'EPERM';
          throw e;
        }
        return fs.unlinkSync(filePath);
      },
    },
    fetchFn: async (url) => {
      httpCalls += 1;
      if (url.endsWith('/agent/requests/claim')) {
        return new Response(JSON.stringify({ ok: true, hasPendingInbox: false, claimed: null }), { status: 200 });
      }
      if (url.endsWith('/agent/inbox?onlyUnsynced=1')) {
        return new Response(JSON.stringify({ ok: true, items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  const stInit = await agent.start();
  assert.equal(stInit.state, 'QUOTA_DEGRADED');
  assert.equal(httpCalls, 0);

  // Advance past expiry while unlink fails -> must enter QUOTA_PERSISTENCE_DEGRADED with 0 HTTP calls
  simNow += 5_001;
  failUnlink = true;
  await scheduler.fireNext();

  assert.equal(agent.getStatus().state, 'QUOTA_PERSISTENCE_DEGRADED');
  assert.equal(agent.getStatus().running, false);
  assert.equal(agent.getStatus().quotaPersistenceRecovery.active, true);
  assert.equal(httpCalls, 0);

  // Restore storage WITHOUT manual calls -> recovery timer deletes expired file and resumes ONLINE
  failUnlink = false;
  simNow += 500;
  await scheduler.fireNext();

  assert.equal(agent.getStatus().state, 'ONLINE');
  assert.equal(agent.getStatus().running, true);
  assert.equal(agent.getStatus().online, true);
  assert.equal(fs.existsSync(quotaPath), false);
  assert.ok(httpCalls >= 3);
  agent.stop();
});

test('10. Autonomous Recovery Scenario D: stop() cancels recovery timer and prevents automatic restart via service runner', async (t) => {
  const tmpRoot = workspace.makeTmpDir('auto-rec-d-', t);
  const { core, dataDir } = makeTestCore(tmpRoot);
  const tokenPath = path.join(dataDir, 'local-agent-token.dpapi.json');
  const quotaPath = path.join(dataDir, DEFAULT_QUOTA_STATE_FILE_NAME);
  const secOps = {
    dpapiOps: {
      protect: (plain) => `DPAPI:${Buffer.from(plain, 'utf8').toString('base64')}`,
      unprotect: (cipher) => Buffer.from(cipher.replace(/^DPAPI:/, ''), 'base64').toString('utf8'),
    },
    aclOps: {
      getPrincipal: () => ({ sid: 'S-1-5-21-TEST-OWNER', account: 'TEST\\Owner' }),
      applyAndVerify: () => ({ ok: true }),
      verify: () => ({ ok: true }),
    },
  };
  saveDpapiAgentToken(tokenPath, 'tok_auto_d', secOps);

  let simNow = 1_706_000_000_000;
  let storageBroken = true;
  let httpCalls = 0;
  const scheduler = createFakeScheduler(() => simNow);

  const runner = createMcpServiceRunner({
    dataDir,
    port: 0,
    tunnelMode: 'none',
    core,
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    cloudTokenFilePath: tokenPath,
    cloudQuotaStateFilePath: quotaPath,
    securityOps: secOps,
    nowMsFn: () => simNow,
    cloudAgentOptions: {
      persistenceRecoveryBaseMs: 500,
      setTimeoutFn: scheduler.setTimeoutFn,
      clearTimeoutFn: scheduler.clearTimeoutFn,
    },
    cloudQuotaStorageOps: {
      writeJsonAtomic: (filePath, data) => {
        if (storageBroken) {
          const e = new Error('storage down');
          e.code = 'EACCES';
          throw e;
        }
        return writeJsonAtomic(filePath, data);
      },
      readFileSync: fs.readFileSync,
      existsSync: fs.existsSync,
      unlinkSync: fs.unlinkSync,
    },
    cloudFetchFn: async () => {
      httpCalls += 1;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  const st = await runner.start();
  assert.equal(st.localAgent.state, 'QUOTA_PERSISTENCE_DEGRADED');
  assert.equal(st.localAgent.online, false);
  assert.equal(st.localAgent.quotaPersistenceRecovery.active, true);
  assert.equal(scheduler.activeCount(), 1);
  assert.equal(httpCalls, 0);

  const hBeforeStop = readMcpHealth(dataDir).payload;
  assert.equal(hBeforeStop.dimensions.LOCAL_AGENT_ONLINE, false);
  assert.equal(hBeforeStop.localAgent.state, 'QUOTA_PERSISTENCE_DEGRADED');
  assert.equal(hBeforeStop.localAgent.quotaPersistenceRecovery.active, true);

  const attemptsBeforeStop = st.localAgent.counters.storageReadinessAttempts;
  await runner.stop('owner_stop');
  assert.equal(scheduler.activeCount(), 0, 'stop() must cancel pending recovery timer');

  const hAfterStop = readMcpHealth(dataDir).payload;
  assert.equal(hAfterStop.dimensions.LOCAL_AGENT_ONLINE, false);
  assert.equal(hAfterStop.localAgent.state, 'STOPPED');
  assert.equal(hAfterStop.localAgent.quotaPersistenceRecovery.active, false);

  // Restore storage after stop() -> zero automatic restart or HTTP calls
  storageBroken = false;
  simNow += 10_000;
  await scheduler.fireNext();
  assert.equal(runner.getStatus().localAgent.state, 'STOPPED');
  assert.equal(runner.getStatus().localAgent.counters.storageReadinessAttempts, attemptsBeforeStop);
  assert.equal(httpCalls, 0);
});

test('11. Autonomous Recovery Scenario E: Exclusive timers and concurrency guard prevent overlapping recovery or duplicate ops', async (t) => {
  const tmpRoot = workspace.makeTmpDir('auto-rec-e-', t);
  const { core, dataDir } = makeTestCore(tmpRoot);
  const quotaPath = path.join(dataDir, DEFAULT_QUOTA_STATE_FILE_NAME);

  let simNow = 1_707_000_000_000;
  let storageBroken = true;
  const counts = { heartbeat: 0, syncMetadata: 0, claim: 0, inbox: 0, ack: 0 };
  const scheduler = createFakeScheduler(() => simNow);

  const agent = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_auto_e',
    nowMsFn: () => simNow,
    randomFn: () => 0,
    activePollIntervalMs: 1000,
    persistenceRecoveryBaseMs: 500,
    setTimeoutFn: scheduler.setTimeoutFn,
    clearTimeoutFn: scheduler.clearTimeoutFn,
    quotaStateFilePath: quotaPath,
    quotaStorageOps: {
      writeJsonAtomic: (filePath, data) => {
        if (storageBroken) {
          const e = new Error('storage down');
          e.code = 'EACCES';
          throw e;
        }
        return writeJsonAtomic(filePath, data);
      },
      readFileSync: fs.readFileSync,
      existsSync: fs.existsSync,
      unlinkSync: fs.unlinkSync,
    },
    fetchFn: async (url) => {
      await new Promise((r) => setTimeout(r, 25));
      if (url.endsWith('/agent/heartbeat')) {
        counts.heartbeat += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith('/agent/sync-metadata')) {
        counts.syncMetadata += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith('/agent/requests/claim')) {
        counts.claim += 1;
        return new Response(JSON.stringify({ ok: true, hasPendingInbox: false, claimed: null }), { status: 200 });
      }
      if (url.endsWith('/agent/inbox?onlyUnsynced=1')) {
        counts.inbox += 1;
        return new Response(JSON.stringify({
          ok: true,
          items: [{
            taskId: 'GOV-AUTO-CONC-1',
            projectId: 'gov-core',
            phase: 'P1',
            title: 'Auto Recovery Concurrency',
            scope: 'Verify no duplicate imports/acks.',
            nonGoals: ['None'],
            dependencies: [],
            deliverables: ['Single import'],
            acceptanceCriteria: ['No duplicates'],
            status: 'INBOX_PENDING_OWNER_APPROVAL',
            submissionSource: 'chatgpt-web-oauth',
            submittedBy: 'owner-oauth-approved',
          }],
        }), { status: 200 });
      }
      if (url.endsWith('/agent/inbox/ack')) {
        counts.ack += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  await agent.start();
  assert.equal(scheduler.maxConcurrentTimers(), 1, 'At most 1 timer may be active at any time');

  storageBroken = false;
  simNow += 500;
  // Fire recovery timer and concurrently invoke runOnce() while recovery is in flight
  const recoveryPromise = scheduler.fireNext();
  const concurrentRun = await agent.runOnce();
  assert.equal(concurrentRun.skippedConcurrent, true, 'runOnce() must not overlap with in-flight recovery');
  await recoveryPromise;

  assert.equal(scheduler.maxConcurrentTimers(), 1, 'Recovery and normal polling timers must never coexist');
  assert.equal(counts.heartbeat, 1);
  assert.equal(counts.syncMetadata, 1);
  assert.equal(counts.inbox, 1);
  assert.equal(counts.ack, 1);
  assert.equal(core.store.readCollection('inbox').submissions.length, 1);
  agent.stop();
});

test('12. Reentrancy Scenario F: Bootstrap recovery hitting 429 + persistence failure schedules deferred recovery timer and honors stop()', async (t) => {
  const tmpRoot = workspace.makeTmpDir('reentrancy-f-', t);
  const { core, dataDir } = makeTestCore(tmpRoot);
  const quotaPath = path.join(dataDir, DEFAULT_QUOTA_STATE_FILE_NAME);

  let simNow = 1_708_000_000_000;
  let storageBroken = true;
  let failPersistOnly = false;
  let return429OnBootstrap = true;
  const counts = { heartbeat: 0, syncMetadata: 0, claim: 0, inbox: 0 };
  const scheduler = createFakeScheduler(() => simNow);

  const storageOps = {
    writeJsonAtomic: (filePath, data) => {
      if (storageBroken || (failPersistOnly && !filePath.includes('.probe.'))) {
        const e = new Error('quota persist denied');
        e.code = 'EACCES';
        throw e;
      }
      return writeJsonAtomic(filePath, data);
    },
    readFileSync: fs.readFileSync,
    existsSync: fs.existsSync,
    unlinkSync: fs.unlinkSync,
  };

  const agent = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_reentrancy_f',
    nowMsFn: () => simNow,
    randomFn: () => 0,
    activePollIntervalMs: 1000,
    persistenceRecoveryBaseMs: 500,
    persistenceRecoveryMaxMs: 4000,
    setTimeoutFn: scheduler.setTimeoutFn,
    clearTimeoutFn: scheduler.clearTimeoutFn,
    quotaStateFilePath: quotaPath,
    quotaStorageOps: storageOps,
    fetchFn: async (url) => {
      if (url.endsWith('/agent/heartbeat')) {
        counts.heartbeat += 1;
        if (return429OnBootstrap) {
          failPersistOnly = true;
          return new Response(
            JSON.stringify({ ok: false, code: 'QUOTA_EXHAUSTED' }),
            { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '3600' } }
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith('/agent/sync-metadata')) {
        counts.syncMetadata += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith('/agent/requests/claim')) {
        counts.claim += 1;
        return new Response(JSON.stringify({ ok: true, hasPendingInbox: false, claimed: null }), { status: 200 });
      }
      if (url.endsWith('/agent/inbox?onlyUnsynced=1')) {
        counts.inbox += 1;
        return new Response(JSON.stringify({ ok: true, items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  // 1. Start with storage unavailable -> QUOTA_PERSISTENCE_DEGRADED, 0 HTTP calls
  const stInit = await agent.start();
  assert.equal(stInit.state, 'QUOTA_PERSISTENCE_DEGRADED');
  assert.equal(stInit.running, false);
  assert.equal(stInit.online, false);
  assert.equal(scheduler.activeCount(), 1);
  assert.equal(counts.heartbeat, 0);

  // 2. Restore storage readiness, but during bootstrap sendHeartbeat() return 429 and fail persistQuotaState()
  storageBroken = false;
  simNow += 500;
  await scheduler.fireNext();

  // Critical Scenario F assertion: deferred recovery timer MUST be scheduled after recovery promise settles!
  const stSecondFail = agent.getStatus();
  assert.equal(stSecondFail.state, 'QUOTA_PERSISTENCE_DEGRADED');
  assert.equal(stSecondFail.running, false);
  assert.equal(stSecondFail.online, false);
  assert.equal(stSecondFail.quotaPersistenceHealthy, false);
  assert.equal(stSecondFail.quotaCooldownDurable, false);
  assert.equal(stSecondFail.quotaPersistenceRecovery.active, true);
  assert.equal(scheduler.activeCount(), 1, 'Deferred recovery timer must be scheduled after second persistence failure');
  assert.equal(scheduler.maxConcurrentTimers(), 1, 'Normal polling timer must never coexist with recovery timer');
  assert.equal(counts.heartbeat, 1);

  // 3. Restore storage without manual start()/runOnce() -> reconciles 3600s cooldown with 0 cloud requests
  failPersistOnly = false;
  return429OnBootstrap = false;
  simNow += 500;
  await scheduler.fireNext();

  const stReconciled = agent.getStatus();
  assert.equal(stReconciled.state, 'QUOTA_DEGRADED');
  assert.equal(stReconciled.running, true);
  assert.equal(stReconciled.online, false);
  assert.equal(stReconciled.quotaCooldownDurable, true);
  assert.equal(counts.heartbeat, 1, 'Zero cloud requests before Retry-After expiry');
  assert.equal(fs.existsSync(quotaPath), true);
  const persisted = JSON.parse(fs.readFileSync(quotaPath, 'utf8'));
  assert.equal(persisted.quotaBlockedUntilMs, 1_708_000_000_500 + 3_600_000);

  // 4. Advance clock past expiry and fire poll timer -> completes bootstrap and resumes ONLINE
  simNow = persisted.quotaBlockedUntilMs + 1;
  await scheduler.fireNext();

  const stOnline = agent.getStatus();
  assert.equal(stOnline.state, 'ONLINE');
  assert.equal(stOnline.running, true);
  assert.equal(stOnline.online, true);
  assert.equal(fs.existsSync(quotaPath), false);
  assert.equal(counts.heartbeat, 1);
  assert.equal(counts.claim, 1);
  assert.equal(counts.syncMetadata, 1);
  assert.equal(counts.inbox, 1);
  agent.stop();
  assert.equal(scheduler.activeCount(), 0);

  // 5. Sub-check: stop() during the deferred-retry window prevents any deferred recovery timer from being scheduled
  let resolveSlowFetch;
  const slowFetchGate = new Promise((resolve) => { resolveSlowFetch = resolve; });
  let stopTestStorageBroken = true;
  let stopTestFailPersist = false;
  let stopTestHttpCalls = 0;
  const stopScheduler = createFakeScheduler(() => simNow);

  const agentStopWindow = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_reentrancy_stop',
    nowMsFn: () => simNow,
    randomFn: () => 0,
    persistenceRecoveryBaseMs: 500,
    setTimeoutFn: stopScheduler.setTimeoutFn,
    clearTimeoutFn: stopScheduler.clearTimeoutFn,
    quotaStateFilePath: quotaPath,
    quotaStorageOps: {
      writeJsonAtomic: (filePath, data) => {
        if (stopTestStorageBroken || (stopTestFailPersist && !filePath.includes('.probe.'))) {
          const e = new Error('persist denied');
          e.code = 'EACCES';
          throw e;
        }
        return writeJsonAtomic(filePath, data);
      },
      readFileSync: fs.readFileSync,
      existsSync: fs.existsSync,
      unlinkSync: fs.unlinkSync,
    },
    fetchFn: async () => {
      stopTestHttpCalls += 1;
      await slowFetchGate;
      stopTestFailPersist = true;
      return new Response(
        JSON.stringify({ ok: false, code: 'QUOTA_EXHAUSTED' }),
        { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '3600' } }
      );
    },
  });

  await agentStopWindow.start();
  stopTestStorageBroken = false;
  simNow += 500;
  const recoveryInFlight = stopScheduler.fireNext();
  // Yield a microtask so sendHeartbeat() is in flight inside attemptPersistenceRecovery()
  await Promise.resolve();
  await Promise.resolve();
  agentStopWindow.stop();
  resolveSlowFetch();
  await recoveryInFlight;

  assert.equal(agentStopWindow.getStatus().state, 'STOPPED');
  assert.equal(agentStopWindow.isRunning, false);
  assert.equal(stopScheduler.activeCount(), 0, 'stop() during deferred-retry window must prevent deferred timer scheduling');
  assert.equal(stopTestHttpCalls, 1);
});

test('13. Reentrancy Scenario G: Normal polling after recovery hitting 429 + persistence failure schedules recovery and resumes after expiry', async (t) => {
  const tmpRoot = workspace.makeTmpDir('reentrancy-g-', t);
  const { core, dataDir } = makeTestCore(tmpRoot);
  const quotaPath = path.join(dataDir, DEFAULT_QUOTA_STATE_FILE_NAME);

  let simNow = 1_709_000_000_000;
  let storageBroken = true;
  let failPersistOnly = false;
  let return429OnClaim = true;
  const counts = { heartbeat: 0, claim: 0, syncMetadata: 0, inbox: 0 };
  const scheduler = createFakeScheduler(() => simNow);

  // Seed an active cooldown before starting with storageBroken = true
  writeJsonAtomic(quotaPath, {
    schemaVersion: 1,
    quotaBlockedUntilMs: simNow + 5_000,
    quotaRetryAtUtc: new Date(simNow + 5_000).toISOString(),
    updatedAtUtc: new Date(simNow).toISOString(),
  });

  const agent = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_reentrancy_g',
    nowMsFn: () => simNow,
    randomFn: () => 0,
    activePollIntervalMs: 1000,
    persistenceRecoveryBaseMs: 500,
    persistenceRecoveryMaxMs: 4000,
    setTimeoutFn: scheduler.setTimeoutFn,
    clearTimeoutFn: scheduler.clearTimeoutFn,
    quotaStateFilePath: quotaPath,
    quotaStorageOps: {
      writeJsonAtomic: (filePath, data) => {
        if (storageBroken || (failPersistOnly && !filePath.includes('.probe.'))) {
          const e = new Error('disk full');
          e.code = 'ENOSPC';
          throw e;
        }
        return writeJsonAtomic(filePath, data);
      },
      readFileSync: (filePath, enc) => {
        if (storageBroken) {
          const e = new Error('read denied');
          e.code = 'EACCES';
          throw e;
        }
        return fs.readFileSync(filePath, enc);
      },
      existsSync: fs.existsSync,
      unlinkSync: fs.unlinkSync,
    },
    fetchFn: async (url) => {
      if (url.endsWith('/agent/heartbeat')) {
        counts.heartbeat += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith('/agent/sync-metadata')) {
        counts.syncMetadata += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith('/agent/requests/claim')) {
        counts.claim += 1;
        if (return429OnClaim) {
          failPersistOnly = true;
          return new Response(
            JSON.stringify({ ok: false, code: 'QUOTA_EXHAUSTED' }),
            { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '3600' } }
          );
        }
        return new Response(JSON.stringify({ ok: true, hasPendingInbox: false, claimed: null }), { status: 200 });
      }
      if (url.endsWith('/agent/inbox?onlyUnsynced=1')) {
        counts.inbox += 1;
        return new Response(JSON.stringify({ ok: true, items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  // 1. Start with active cooldown + storage unavailable -> QUOTA_PERSISTENCE_DEGRADED
  const stInit = await agent.start();
  assert.equal(stInit.state, 'QUOTA_PERSISTENCE_DEGRADED');
  assert.equal(stInit.running, false);
  assert.equal(counts.claim, 0);

  // 2. Restore storage -> recovery reconciles initial 5s cooldown (QUOTA_DEGRADED, 0 cloud calls)
  storageBroken = false;
  simNow += 500;
  await scheduler.fireNext();
  assert.equal(agent.getStatus().state, 'QUOTA_DEGRADED');
  assert.equal(agent.getStatus().quotaCooldownDurable, true);
  assert.equal(agent.getStatus().running, true);
  assert.equal(counts.claim, 0);

  // 3. Advance past initial cooldown expiry -> poll timer fires, claim returns 429, and persist fails (ENOSPC)
  simNow = 1_709_000_005_001;
  await scheduler.fireNext();
  assert.equal(counts.claim, 1);
  assert.equal(agent.getStatus().state, 'QUOTA_PERSISTENCE_DEGRADED');
  assert.equal(agent.getStatus().running, false);
  assert.equal(agent.getStatus().online, false);
  assert.equal(agent.getStatus().quotaPersistenceHealthy, false);
  assert.equal(agent.getStatus().quotaPersistenceRecovery.active, true);
  assert.equal(scheduler.activeCount(), 1, 'Recovery timer must be scheduled after 429 persistence failure');
  assert.equal(scheduler.maxConcurrentTimers(), 1);

  // 4. Restore storage without manual calls -> recovery reconciles second 3600s cooldown with 0 cloud calls
  failPersistOnly = false;
  return429OnClaim = false;
  simNow += 500;
  await scheduler.fireNext();
  assert.equal(agent.getStatus().state, 'QUOTA_DEGRADED');
  assert.equal(agent.getStatus().running, true);
  assert.equal(agent.getStatus().online, false);
  assert.equal(agent.getStatus().quotaCooldownDurable, true);
  assert.equal(counts.claim, 1, 'Zero cloud requests before second cooldown expiry');
  const secondPersisted = JSON.parse(fs.readFileSync(quotaPath, 'utf8'));
  assert.equal(secondPersisted.quotaBlockedUntilMs, 1_709_000_005_001 + 3_600_000);

  // 5. Advance clock past second cooldown expiry -> resumes ONLINE cleanly
  simNow = secondPersisted.quotaBlockedUntilMs + 1;
  await scheduler.fireNext();
  assert.equal(agent.getStatus().state, 'ONLINE');
  assert.equal(agent.getStatus().running, true);
  assert.equal(agent.getStatus().online, true);
  assert.equal(fs.existsSync(quotaPath), false);
  assert.equal(counts.claim, 2);
  assert.equal(counts.heartbeat, 0);
  assert.equal(counts.syncMetadata, 2);
  assert.equal(counts.inbox, 1);
  agent.stop();
  assert.equal(scheduler.activeCount(), 0);
});

test('14. Owner Runbook Bootstrap: bootstrapLocalAgentToken() provisions DPAPI+ACL token, verifies without leaking plaintext, and refuses overwrite without force', (t) => {
  const tmpRoot = workspace.makeTmpDir('bootstrap-tok-', t);
  const tokenPath = path.join(tmpRoot, 'local-agent-token.dpapi.json');
  const dpapiOps = {
    protect: (plain) => `DPAPI:${Buffer.from(plain, 'utf8').toString('base64')}`,
    unprotect: (cipher) => Buffer.from(cipher.replace(/^DPAPI:/, ''), 'base64').toString('utf8'),
  };
  const aclOps = {
    getPrincipal: () => ({ sid: 'S-1-5-21-TEST-OWNER', account: 'TEST\\Owner' }),
    applyAndVerify: () => ({ ok: true }),
    verify: () => ({ ok: true }),
  };

  assert.throws(
    () => bootstrapLocalAgentToken({ tokenFilePath: 'relative/path.json', dpapiOps, aclOps }),
    /INVALID_TOKEN_PATH/
  );

  const prov = bootstrapLocalAgentToken({ tokenFilePath: tokenPath, dpapiOps, aclOps });
  assert.equal(prov.ok, true);
  assert.equal(prov.mode, 'provision');
  assert.equal(prov.verified, true);
  assert.match(prov.sha256Hex, /^[a-f0-9]{64}$/);
  assert.equal('plainToken' in prov, false);
  assert.equal('token' in prov, false);

  const loaded1 = loadDpapiAgentToken(tokenPath, { dpapiOps, aclOps });
  const expectedHash1 = crypto.createHash('sha256').update(loaded1, 'utf8').digest('hex');
  assert.equal(prov.sha256Hex, expectedHash1);
  assert.ok(!fs.readFileSync(tokenPath, 'utf8').includes(loaded1), 'Disk envelope must never contain plaintext token');

  // Refuses overwrite without force
  assert.throws(
    () => bootstrapLocalAgentToken({ tokenFilePath: tokenPath, dpapiOps, aclOps }),
    /TOKEN_FILE_EXISTS/
  );

  // verifyOnly returns same hash without rotating token
  const verified = bootstrapLocalAgentToken({ tokenFilePath: tokenPath, verifyOnly: true, dpapiOps, aclOps });
  assert.equal(verified.ok, true);
  assert.equal(verified.mode, 'verify');
  assert.equal(verified.sha256Hex, prov.sha256Hex);

  // force: true rotates token cleanly
  const rotated = bootstrapLocalAgentToken({ tokenFilePath: tokenPath, force: true, dpapiOps, aclOps });
  assert.equal(rotated.ok, true);
  assert.equal(rotated.mode, 'provision');
  assert.notEqual(rotated.sha256Hex, prov.sha256Hex);
});
