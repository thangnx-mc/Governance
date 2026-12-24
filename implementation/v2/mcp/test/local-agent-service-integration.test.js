'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { createGovernanceCore } = require('../../core/src');
const { createMcpServiceRunner } = require('../src/mcp-service-runner');
const { readMcpHealth } = require('../src/mcp-health');
const {
  saveDpapiAgentToken,
  createLocalAgentClient,
  DEFAULT_MAX_IDLE_POLL_MS,
} = require('../src/local-agent-client');
const { registerGovernanceProject } = require('../packaging/register-governance-project');
const { createWorkspaceTracker } = require('../../test-helpers/controlled-workspace');

const workspace = createWorkspaceTracker();

async function loadCloudModules() {
  const { createD1SqliteAdapter, loadAllMigrationsSql } = await import('../../mcp-cloud/test/d1-sqlite-adapter.js');
  const { createCloudWorker } = await import('../../mcp-cloud/src/worker.js');
  const { sha256Hex } = await import('../../mcp-cloud/src/crypto-web.js');
  return { createD1SqliteAdapter, loadAllMigrationsSql, createCloudWorker, sha256Hex };
}

function makeSecurityOps(ownerSid = 'S-1-5-21-TEST-OWNER') {
  return {
    dpapiOps: {
      protect: (plain) => `DPAPI:${Buffer.from(plain, 'utf8').toString('base64')}`,
      unprotect: (cipher) => Buffer.from(cipher.replace(/^DPAPI:/, ''), 'base64').toString('utf8'),
    },
    aclOps: {
      getPrincipal: () => ({ sid: ownerSid, account: 'TEST\\Owner' }),
      applyAndVerify: () => ({ ok: true }),
      verify: () => ({ ok: true }),
    },
  };
}

function setupIsolatedCore(tmpRoot, secOps) {
  const dataDir = path.join(tmpRoot, 'core-data');
  const projRoot = path.join(tmpRoot, 'proj-gov-core');
  fs.mkdirSync(path.join(projRoot, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(projRoot, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(projRoot, 'docs', 'README.md'), '# Gov Core\n', 'utf8');

  const core = createGovernanceCore({ dataDir, ownerSidOps: secOps.aclOps });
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

async function createTestCloud(overrides = {}) {
  const { createD1SqliteAdapter, loadAllMigrationsSql, createCloudWorker, sha256Hex } = await loadCloudModules();
  const migrationSql = loadAllMigrationsSql(path.resolve(__dirname, '../../mcp-cloud/migrations'));
  const db = createD1SqliteAdapter(':memory:', migrationSql);
  const worker = createCloudWorker({ nowMsFn: overrides.nowMsFn });
  const agentToken = 'gov_service_agent_token_001';
  const publicOrigin = 'https://governance-mcp-cloud.test.workers.dev';
  const env = {
    DB: db,
    PUBLIC_ORIGIN: publicOrigin,
    TRUSTED_ORIGINS: 'https://chatgpt.com',
    OAUTH_SIGNING_SECRET: Buffer.from('0123456789abcdef0123456789abcdef').toString('base64'),
    LOCAL_AGENT_TOKEN_HASH: await sha256Hex(agentToken),
    LOCAL_AGENT_HEARTBEAT_TTL_MS: '150000',
    LOCAL_REQUEST_TTL_MS: '30000',
    LOCAL_WAIT_TIMEOUT_MS: '1500',
    MAX_DAILY_REQUESTS_GUARD: String(overrides.maxDailyRequests || 80000),
    MAX_DAILY_WRITES_GUARD: String(overrides.maxDailyWrites || 80000),
  };
  return { db, worker, env, agentToken, publicOrigin, cloudFetch: (u, i) => worker.fetch(new Request(u, i), env) };
}

async function issueCloudAccessToken(worker, env, publicOrigin) {
  const host = new URL(publicOrigin).host;
  const reg = await (await worker.fetch(new Request(`${publicOrigin}/oauth/register`, {
    method: 'POST',
    headers: { Host: host, 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'ChatGPT', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] }),
  }), env)).json();
  const verifier = 'service-integration-verifier-1234567890-abcdefg';
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const getAuth = await worker.fetch(new Request(`${publicOrigin}/oauth/authorize?client_id=${reg.client_id}&redirect_uri=${encodeURIComponent('https://chatgpt.com/connector_platform_oauth_redirect')}&state=s1&scope=mcp:read%20mcp:inbox:write&resource=${encodeURIComponent(`${publicOrigin}/mcp`)}&code_challenge=${challenge}&code_challenge_method=S256`, {
    method: 'GET',
    headers: { Host: host },
  }), env);
  const sid = getAuth.headers.get('set-cookie').match(/gov_oauth_sid=([^;]+)/)[1];
  const postAuth = await worker.fetch(new Request(`${publicOrigin}/oauth/authorize`, {
    method: 'POST',
    headers: { Host: host, Origin: publicOrigin, 'Content-Type': 'application/x-www-form-urlencoded', Cookie: `gov_oauth_sid=${sid}` },
    body: new URLSearchParams({ csrf: sid, client_id: reg.client_id, redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect', state: 's1', decision: 'approve' }).toString(),
  }), env);
  const code = new URL(postAuth.headers.get('location')).searchParams.get('code');
  const tok = await (await worker.fetch(new Request(`${publicOrigin}/oauth/token`, {
    method: 'POST',
    headers: { Host: host, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect', code_verifier: verifier, resource: `${publicOrigin}/mcp` }).toString(),
  }), env)).json();
  return tok.access_token;
}

test.afterEach(() => {
  workspace.cleanupAll();
});

test('1–5 & 15–17: Service lifecycle starts/stops Local Agent, syncs & prunes metadata, blocks duplicates, and recovers across restart', async (t) => {
  const tmpRoot = workspace.makeTmpDir('svc-lifecycle-', t);
  const secOps = makeSecurityOps();
  const { core, dataDir } = setupIsolatedCore(tmpRoot, secOps);
  const cloud = await createTestCloud();

  const tokenFilePath = path.join(dataDir, 'local-agent-token.dpapi.json');
  saveDpapiAgentToken(tokenFilePath, cloud.agentToken, secOps);

  const runner1 = createMcpServiceRunner({
    dataDir,
    port: 0,
    tunnelMode: 'none',
    core,
    cloudBaseUrl: cloud.publicOrigin,
    cloudTokenFilePath: tokenFilePath,
    cloudFetchFn: cloud.cloudFetch,
    securityOps: secOps,
    cloudAgentOptions: { activePollIntervalMs: 5000, maxIdlePollIntervalMs: 30000 },
  });

  const st1 = await runner1.start();
  assert.equal(st1.started, true);
  assert.equal(st1.localAgent.online, true);
  assert.equal(st1.localAgent.state, 'ONLINE');

  // Health file reflects LOCAL_AGENT_ONLINE = true
  const h1 = readMcpHealth(dataDir);
  assert.equal(h1.payload.dimensions.LOCAL_AGENT_ONLINE, true);
  assert.equal(h1.payload.localAgent.state, 'ONLINE');

  // Duplicate service startup blocked by single-instance lock
  const dupRunner = createMcpServiceRunner({ dataDir, port: 0, tunnelMode: 'none', core });
  await assert.rejects(() => dupRunner.start(), /DUPLICATE_SERVICE_INSTANCE/);

  // Initial metadata sync populated D1 without local paths
  const d1Proj = await cloud.db.prepare('SELECT * FROM projects_metadata WHERE project_id = ?').bind('gov-core').first();
  assert.equal(d1Proj.name, 'Governance Core');
  assert.ok(!JSON.stringify(d1Proj).includes(tmpRoot));

  // Mutate local metadata (add second project + task), then trigger sync; then archive/delete and verify fullSync prunes D1
  const proj2Root = path.join(tmpRoot, 'proj-2');
  fs.mkdirSync(path.join(proj2Root, 'docs'), { recursive: true });
  core.registry.registerProject({
    projectId: 'gov-aux',
    name: 'Aux Project',
    canonicalRootPath: proj2Root,
    allowedReadRoots: ['docs'],
    docsRoot: 'docs',
  });
  await runner1.syncLocalAgentNow();
  // Force metadata sync interval bypass via direct sync on restart
  await runner1.stop('test_restart');

  const hStopped = readMcpHealth(dataDir);
  assert.equal(hStopped.payload.dimensions.LOCAL_AGENT_ONLINE, false);
  assert.equal(hStopped.payload.localAgent.state, 'STOPPED');

  // Restart service runner and verify recovery + metadata sync
  const runner2 = createMcpServiceRunner({
    dataDir,
    port: 0,
    tunnelMode: 'none',
    core,
    cloudBaseUrl: cloud.publicOrigin,
    cloudTokenFilePath: tokenFilePath,
    cloudFetchFn: cloud.cloudFetch,
    securityOps: secOps,
  });
  const st2 = await runner2.start();
  assert.equal(st2.localAgent.online, true);
  const d1Proj2 = await cloud.db.prepare('SELECT * FROM projects_metadata WHERE project_id = ?').bind('gov-aux').first();
  assert.equal(d1Proj2.name, 'Aux Project');

  // Remove gov-aux from local registry and verify fullSync prunes it from D1
  const pCol = core.store.readCollection('projects');
  pCol.projects = pCol.projects.filter((p) => p.projectId !== 'gov-aux');
  core.store.writeCollection('projects', pCol);
  await runner2.stop('cleanup');

  const runner3 = createMcpServiceRunner({
    dataDir,
    port: 0,
    tunnelMode: 'none',
    core,
    cloudBaseUrl: cloud.publicOrigin,
    cloudTokenFilePath: tokenFilePath,
    cloudFetchFn: cloud.cloudFetch,
    securityOps: secOps,
  });
  await runner3.start();
  const prunedRow = await cloud.db.prepare('SELECT * FROM projects_metadata WHERE project_id = ?').bind('gov-aux').first();
  assert.equal(prunedRow, null, 'Deleted local project must be pruned from D1 on fullSync');
  await runner3.stop('done');
  cloud.db.close();
});

test('3 & 15: Agent startup failure (missing token / bad ACL / 401) never reports LOCAL_AGENT_ONLINE', async (t) => {
  const tmpRoot = workspace.makeTmpDir('svc-fail-', t);
  const secOps = makeSecurityOps();
  const { core, dataDir } = setupIsolatedCore(tmpRoot, secOps);
  const cloud = await createTestCloud();

  // Case A: Missing DPAPI token file
  const runnerMissing = createMcpServiceRunner({
    dataDir,
    port: 0,
    tunnelMode: 'none',
    core,
    cloudBaseUrl: cloud.publicOrigin,
    cloudTokenFilePath: path.join(dataDir, 'nonexistent-token.dpapi.json'),
    cloudFetchFn: cloud.cloudFetch,
    securityOps: secOps,
  });
  const stA = await runnerMissing.start();
  assert.equal(stA.localAgent.online, false);
  assert.equal(stA.localAgent.state, 'START_FAILED');
  assert.equal(readMcpHealth(dataDir).payload.dimensions.LOCAL_AGENT_ONLINE, false);
  await runnerMissing.stop('done');

  // Case B: Bad ACL on DPAPI token file
  const tokenFilePath = path.join(dataDir, 'bad-acl-token.dpapi.json');
  saveDpapiAgentToken(tokenFilePath, cloud.agentToken, secOps);
  const badAclOps = {
    ...secOps,
    aclOps: { ...secOps.aclOps, verify: () => ({ ok: false, reason: 'Unexpected ACE' }) },
  };
  const runnerBadAcl = createMcpServiceRunner({
    dataDir,
    port: 0,
    tunnelMode: 'none',
    core,
    cloudBaseUrl: cloud.publicOrigin,
    cloudTokenFilePath: tokenFilePath,
    cloudFetchFn: cloud.cloudFetch,
    securityOps: badAclOps,
  });
  const stB = await runnerBadAcl.start();
  assert.equal(stB.localAgent.online, false);
  assert.equal(stB.localAgent.state, 'START_FAILED');
  await runnerBadAcl.stop('done');

  // Case C: Wrong token (401 UNAUTHORIZED_AGENT)
  const wrongTokenPath = path.join(dataDir, 'wrong-token.dpapi.json');
  saveDpapiAgentToken(wrongTokenPath, 'wrong_token', secOps);
  const runner401 = createMcpServiceRunner({
    dataDir,
    port: 0,
    tunnelMode: 'none',
    core,
    cloudBaseUrl: cloud.publicOrigin,
    cloudTokenFilePath: wrongTokenPath,
    cloudFetchFn: cloud.cloudFetch,
    securityOps: secOps,
  });
  const stC = await runner401.start();
  assert.equal(stC.localAgent.online, false);
  assert.equal(stC.localAgent.state, 'START_FAILED');
  await runner401.stop('done');

  cloud.db.close();
});

test('6–9: Cloud inbox submission syncs to local Owner inbox idempotently, preserves INBOX_PENDING_OWNER_APPROVAL, and recovers after outage', async (t) => {
  const tmpRoot = workspace.makeTmpDir('svc-inbox-', t);
  const secOps = makeSecurityOps();
  const { core, dataDir } = setupIsolatedCore(tmpRoot, secOps);
  const cloud = await createTestCloud();
  const tokenFilePath = path.join(dataDir, 'local-agent-token.dpapi.json');
  saveDpapiAgentToken(tokenFilePath, cloud.agentToken, secOps);

  // Simulate intermittent network failure on first call after start, then recovery
  let failNetwork = false;
  const flakyFetch = async (url, init) => {
    if (failNetwork) throw new Error('ECONNRESET');
    return cloud.cloudFetch(url, init);
  };

  const runner = createMcpServiceRunner({
    dataDir,
    port: 0,
    tunnelMode: 'none',
    core,
    cloudBaseUrl: cloud.publicOrigin,
    cloudTokenFilePath: tokenFilePath,
    cloudFetchFn: flakyFetch,
    securityOps: secOps,
  });
  await runner.start();

  // Submit a task directly to Cloud MCP via ChatGPT OAuth token
  const accessToken = await issueCloudAccessToken(cloud.worker, cloud.env, cloud.publicOrigin);
  const mcpRes = await cloud.worker.fetch(new Request(`${cloud.publicOrigin}/mcp`, {
    method: 'POST',
    headers: {
      Host: new URL(cloud.publicOrigin).host,
      Origin: 'https://chatgpt.com',
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'submit_task_inbox',
        arguments: {
          taskId: 'GOV-SYNC-1',
          projectId: 'gov-core',
          phase: 'P1',
          title: 'Cloud to Local Inbox Sync Test',
          scope: 'Ensure cloud submission appears locally pending Owner approval.',
          nonGoals: ['No auto-approval'],
          dependencies: [],
          deliverables: ['Local inbox entry'],
          acceptanceCriteria: ['INBOX_PENDING_OWNER_APPROVAL preserved'],
        },
      },
    }),
  }), cloud.env);
  assert.equal(mcpRes.status, 200);

  // Simulate network outage first
  failNetwork = true;
  await assert.rejects(() => runner.syncLocalAgentNow(), /ECONNRESET/);

  // Reconnect and sync
  failNetwork = false;
  await runner.syncLocalAgentNow();

  const localInbox1 = core.store.readCollection('inbox').submissions;
  assert.equal(localInbox1.length, 1);
  assert.equal(localInbox1[0].taskId, 'GOV-SYNC-1');
  assert.equal(localInbox1[0].status, 'INBOX_PENDING_OWNER_APPROVAL');
  assert.equal(localInbox1[0].submissionSource, 'chatgpt-web-oauth');

  // Repeated sync must not duplicate
  await runner.syncLocalAgentNow();
  const localInbox2 = core.store.readCollection('inbox').submissions;
  assert.equal(localInbox2.length, 1);

  await runner.stop('done');
  cloud.db.close();
});

test('10–14: 24-hour simulated request budgets (Idle, Busy, Network Outage) stay well under 60,000 req/day and quota exhaustion degrades cleanly', async (t) => {
  const tmpRoot = workspace.makeTmpDir('svc-budget-', t);
  const secOps = makeSecurityOps();
  const { core, dataDir } = setupIsolatedCore(tmpRoot, secOps);

  assert.equal(DEFAULT_MAX_IDLE_POLL_MS, 8_000);

  // Scenario A: 24-hour Idle simulation (simulated clock advancing by nextPollDelayMs)
  let simNow = 1_700_000_000_000;
  const idleCloud = await createTestCloud({ nowMsFn: () => simNow });
  const idleAgent = createLocalAgentClient(core, {
    cloudBaseUrl: idleCloud.publicOrigin,
    tokenProvider: () => idleCloud.agentToken,
    fetchFn: idleCloud.cloudFetch,
    nowMsFn: () => simNow,
  });
  await idleAgent.start();
  idleAgent.stop(); // prevent real timer; drive deterministically via runOnce()
  idleCloud.db.resetMetrics();
  const dayEnd = simNow + 24 * 60 * 60 * 1000;
  while (simNow < dayEnd) {
    const r = await idleAgent.runOnce();
    simNow += r.nextPollDelayMs;
  }
  const idleCounts = idleAgent.getStatus().counters;
  const idleD1 = idleCloud.db.getMetrics();
  // Conservative upper-bound Cloudflare D1 scan estimate (NOT measured production billing):
  // Assumes full 50-item inbox + 50-row local_requests backlog scanned per claim (~161 rows/claim),
  // 10 rows/metadata check, 50 rows/inbox sync.
  const idleEstUpperBoundScanned = (idleCounts.claimRequests * 161) + (idleCounts.metadataSyncRequests * 10) + (idleCounts.inboxSyncRequests * 50);
  t.diagnostic(`24h Idle (8s max idle poll) [SQLite returned/written != CF D1 billing]: totalRequests=${idleCounts.totalRequests}, sqliteReadStmts=${idleD1.readStatements}, sqliteWriteStmts=${idleD1.writeStatements}, sqliteRowsReturned=${idleD1.rowsReturned}, sqliteRowsWritten=${idleD1.rowsWritten}, cfUpperBoundRowsScannedEst=${idleEstUpperBoundScanned}`);
  assert.ok(idleCounts.totalRequests < 15_000, `Expected 24h idle < 15,000 req/day, got ${idleCounts.totalRequests}`);
  assert.ok(idleD1.rowsReturned < 50_000, `Expected 24h idle SQLite rowsReturned < 50,000/day, got ${idleD1.rowsReturned}`);
  assert.ok(idleD1.rowsWritten < 30_000, `Expected 24h idle SQLite rowsWritten < 30,000/day, got ${idleD1.rowsWritten}`);
  assert.ok(idleEstUpperBoundScanned < 2_500_000, `Expected conservative CF D1 upper-bound scan < 2.5M/day (vs 5M limit), got ${idleEstUpperBoundScanned}`);
  idleCloud.db.close();

  // Scenario B: 24-hour Busy simulation (200 local tool executions + 50 inbox submissions)
  simNow = 1_700_100_000_000;
  const busyCloud = await createTestCloud({ nowMsFn: () => simNow });
  let pendingWorkRemaining = 200;
  const busyAgent = createLocalAgentClient(core, {
    cloudBaseUrl: busyCloud.publicOrigin,
    tokenProvider: () => busyCloud.agentToken,
    nowMsFn: () => simNow,
    fetchFn: async (url, init) => {
      if (url.endsWith('/agent/requests/claim') && pendingWorkRemaining > 0) {
        pendingWorkRemaining -= 1;
        return new Response(JSON.stringify({
          ok: true,
          hasPendingInbox: pendingWorkRemaining % 4 === 0,
          claimed: {
            requestId: `busy-${pendingWorkRemaining}`,
            toolName: 'list_project_docs',
            args: { projectId: 'gov-core' },
            expiresAtMs: simNow + 45000,
          },
        }), { status: 200 });
      }
      if (url.includes('/result')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return busyCloud.cloudFetch(url, init);
    },
  });
  await busyAgent.start();
  busyAgent.stop();
  busyCloud.db.resetMetrics();
  const busyEnd = simNow + 24 * 60 * 60 * 1000;
  while (simNow < busyEnd) {
    const r = await busyAgent.runOnce();
    simNow += r.nextPollDelayMs;
  }
  const busyCounts = busyAgent.getStatus().counters;
  const busyD1 = busyCloud.db.getMetrics();
  const busyEstUpperBoundScanned = (busyCounts.claimRequests * 161) + (busyCounts.metadataSyncRequests * 10) + (busyCounts.inboxSyncRequests * 50);
  t.diagnostic(`24h Busy (200 tools + 50 inbox) [SQLite returned/written != CF D1 billing]: totalRequests=${busyCounts.totalRequests}, sqliteReadStmts=${busyD1.readStatements}, sqliteWriteStmts=${busyD1.writeStatements}, sqliteRowsReturned=${busyD1.rowsReturned}, sqliteRowsWritten=${busyD1.rowsWritten}, cfUpperBoundRowsScannedEst=${busyEstUpperBoundScanned}`);
  assert.ok(busyCounts.totalRequests < 20_000, `Expected 24h busy < 20,000 req/day (target <= 60,000), got ${busyCounts.totalRequests}`);
  assert.ok(busyD1.rowsReturned < 100_000, `Expected 24h busy SQLite rowsReturned < 100,000/day, got ${busyD1.rowsReturned}`);
  assert.ok(busyD1.rowsWritten < 40_000, `Expected 24h busy SQLite rowsWritten < 40,000/day, got ${busyD1.rowsWritten}`);
  assert.ok(busyEstUpperBoundScanned < 2_500_000, `Expected conservative CF D1 upper-bound scan < 2.5M/day (vs 5M limit), got ${busyEstUpperBoundScanned}`);
  busyCloud.db.close();

  // Scenario C: 24-hour Network Outage / Retry simulation (no retry storm)
  let outageFailures = 0;
  let outageNow = 0;
  let outageReqs = 0;
  const { computeBackoffMs } = require('../src/local-agent-client');
  while (outageNow < 24 * 60 * 60 * 1000) {
    outageReqs += 1;
    outageFailures += 1;
    outageNow += computeBackoffMs(outageFailures, { baseMs: 5000, maxMs: 300000, randomFn: () => 0 });
  }
  assert.ok(outageReqs < 400, `Expected 24h outage retries < 400 req/day, got ${outageReqs}`);

  // Scenario D: Cloud quota exhaustion (429 QUOTA_EXHAUSTED) -> QUOTA_DEGRADED in mcp-health.json
  const quotaCloud = await createTestCloud({ maxDailyRequests: 2 });
  const tokenFilePath = path.join(dataDir, 'quota-token.dpapi.json');
  saveDpapiAgentToken(tokenFilePath, quotaCloud.agentToken, secOps);
  const runner = createMcpServiceRunner({
    dataDir,
    port: 0,
    tunnelMode: 'none',
    core,
    cloudBaseUrl: quotaCloud.publicOrigin,
    cloudTokenFilePath: tokenFilePath,
    cloudFetchFn: quotaCloud.cloudFetch,
    securityOps: secOps,
  });
  try {
    await runner.start();
    // start() hits MAX_DAILY_REQUESTS_GUARD=2 on its 3rd call and enters QUOTA_DEGRADED
    const statusAfterStart = runner.getStatus();
    assert.equal(statusAfterStart.localAgent.state, 'QUOTA_DEGRADED');
    assert.equal(statusAfterStart.localAgent.counters.quotaExhaustedCount >= 1, true);
    // Subsequent runOnce() during active Retry-After window skips without issuing repeated requests
    const skipped = await runner.syncLocalAgentNow();
    assert.equal(skipped.ok, false);
    assert.equal(skipped.skippedQuotaWindow, true);
  } finally {
    await runner.stop('done');
    quotaCloud.db.close();
  }
});

test('15. Stage A: registerGovernanceProject() registers gov-core idempotently in isolated fixture, syncs SYNCED provenance, and unblocks submit_task_inbox', async (t) => {
  const tmpRoot = workspace.makeTmpDir('reg-proj-', t);
  const secOps = makeSecurityOps();
  const dataDir = path.join(tmpRoot, 'isolated-core-data');
  const projRoot = path.join(tmpRoot, 'isolated-gov-repo');
  fs.mkdirSync(path.join(projRoot, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(projRoot, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(projRoot, 'docs', 'README.md'), '# Isolated Governance\n', 'utf8');

  const preVerify = registerGovernanceProject({ dataDir, rootPath: projRoot, verifyOnly: true, ownerSidOps: secOps.aclOps });
  assert.equal(preVerify.ok, false);
  assert.equal(preVerify.registered, false);

  const reg1 = registerGovernanceProject({ dataDir, rootPath: projRoot, ownerSidOps: secOps.aclOps });
  assert.equal(reg1.ok, true);
  assert.equal(reg1.mode, 'registered');
  assert.equal(reg1.project.projectId, 'gov-core');

  const reg2 = registerGovernanceProject({ dataDir, rootPath: projRoot, ownerSidOps: secOps.aclOps });
  assert.equal(reg2.ok, true);
  assert.equal(reg2.mode, 'already_registered');
  assert.equal(reg2.alreadyRegistered, true);

  const core = createGovernanceCore({ dataDir, ownerSidOps: secOps.aclOps });
  const cloud = await createTestCloud();
  const agent = createLocalAgentClient(core, {
    cloudBaseUrl: cloud.publicOrigin,
    tokenProvider: () => cloud.agentToken,
    fetchFn: cloud.cloudFetch,
  });
  await agent.syncPermittedMetadata({ force: true, fullSync: true });

  const accessToken = await issueCloudAccessToken(cloud.worker, cloud.env, cloud.publicOrigin);
  const listRes = await cloud.worker.fetch(new Request(`${cloud.publicOrigin}/mcp`, {
    method: 'POST',
    headers: { Host: new URL(cloud.publicOrigin).host, Origin: 'https://chatgpt.com', Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_projects', arguments: {} } }),
  }), cloud.env);
  const listPayload = JSON.parse((await listRes.json()).result.content[0].text);
  assert.equal(listPayload.ok, true);
  assert.equal(listPayload.projects.length, 1);
  assert.equal(listPayload.projects[0].projectId, 'gov-core');
  assert.equal(listPayload.syncProvenance.status, 'SYNCED');

  const submitRes = await cloud.worker.fetch(new Request(`${cloud.publicOrigin}/mcp`, {
    method: 'POST',
    headers: { Host: new URL(cloud.publicOrigin).host, Origin: 'https://chatgpt.com', Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'submit_task_inbox',
        arguments: {
          taskId: 'GOV-STAGE-A-TEST-1',
          projectId: 'gov-core',
          phase: 'P1',
          title: 'Isolated Registration Verification',
          scope: 'Verify active project registration unblocks inbox submission.',
          nonGoals: ['No auto-approval'],
          dependencies: [],
          deliverables: ['Inbox item'],
          acceptanceCriteria: ['INBOX_PENDING_OWNER_APPROVAL'],
        },
      },
    }),
  }), cloud.env);
  const submitPayload = JSON.parse((await submitRes.json()).result.content[0].text);
  assert.equal(submitPayload.ok, true);
  assert.equal(submitPayload.submission.status, 'INBOX_PENDING_OWNER_APPROVAL');

  cloud.db.close();
});
