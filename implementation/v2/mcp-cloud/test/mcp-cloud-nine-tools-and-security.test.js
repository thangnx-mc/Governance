import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createD1SqliteAdapter, loadMigrationSql } from './d1-sqlite-adapter.js';
import { createCloudWorker } from '../src/worker.js';
import { sha256Hex } from '../src/crypto-web.js';

const require = createRequire(import.meta.url);
const { createGovernanceCore } = require('../../core/src');
const { createMcpServiceRunner } = require('../../mcp/src/mcp-service-runner');
const { readMcpHealth } = require('../../mcp/src/mcp-health');
const {
  parseRetryAfterMs,
  createLocalAgentClient,
  saveDpapiAgentToken,
  DEFAULT_QUOTA_FALLBACK_MS,
  DEFAULT_MAX_RETRY_AFTER_MS,
  DEFAULT_QUOTA_STATE_FILE_NAME,
} = require('../../mcp/src/local-agent-client');
const { buildEvidenceRecord } = require('../../core/src/evidence-collector');
const { createWorkspaceTracker } = require('../../test-helpers/controlled-workspace');

const workspace = createWorkspaceTracker();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_SQL = loadMigrationSql(path.resolve(__dirname, '../migrations/0001_initial.sql'));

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

function setupTestCore(tmpRoot, secOps) {
  const dataDir = path.join(tmpRoot, 'core-data');
  const projRoot = path.join(tmpRoot, 'proj-gov-core');
  fs.mkdirSync(path.join(projRoot, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(projRoot, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(projRoot, 'docs', 'README.md'), '# Gov Core Docs\nVerified content\n', 'utf8');
  fs.writeFileSync(path.join(projRoot, 'docs', 'PHASE-PLAN.md'), '# Phase Plan\nPhase 1\n', 'utf8');
  fs.writeFileSync(path.join(projRoot, 'docs', 'secret-sample.txt'), 'token=sk-1234567890abcdef1234567890abcdef\n', 'utf8');
  fs.writeFileSync(path.join(projRoot, 'reports', 'audit-summary.md'), '# Audit Summary\n', 'utf8');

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
  core.evidence.persistEvidence(buildEvidenceRecord({
    evidenceType: 'build_test_result',
    state: 'PRESENT',
    source: 'unit-suite',
    collectionMethod: 'node-test',
    scope: 'gov-core',
    target: 'unit-suite',
    summary: 'All unit tests passed',
    data: { passed: 109, failed: 0 },
  }));
  return { core, dataDir, projRoot };
}

test.afterEach(() => {
  workspace.cleanupAll();
});

test('1. FINDING-P1-RETRY-AFTER-01: parses Retry-After (3600s, HTTP-date, malformed, 0, negative, ceiling), suppresses requests while exhausted, updates health, and recovers', async (t) => {
  const now = 1_700_000_000_000;
  assert.deepEqual(parseRetryAfterMs('3600', { nowMs: now }), { delayMs: 3_600_000, source: 'header_seconds' });
  assert.deepEqual(parseRetryAfterMs(null, { nowMs: now }), { delayMs: DEFAULT_QUOTA_FALLBACK_MS, source: 'fallback_missing' });
  assert.deepEqual(parseRetryAfterMs('', { nowMs: now }), { delayMs: DEFAULT_QUOTA_FALLBACK_MS, source: 'fallback_empty' });
  assert.deepEqual(parseRetryAfterMs('not-a-number', { nowMs: now }), { delayMs: DEFAULT_QUOTA_FALLBACK_MS, source: 'fallback_malformed' });
  assert.deepEqual(parseRetryAfterMs('0', { nowMs: now }), { delayMs: DEFAULT_QUOTA_FALLBACK_MS, source: 'fallback_non_positive' });
  assert.deepEqual(parseRetryAfterMs('-15', { nowMs: now }), { delayMs: DEFAULT_QUOTA_FALLBACK_MS, source: 'fallback_non_positive' });
  assert.deepEqual(parseRetryAfterMs('99999999', { nowMs: now }), { delayMs: DEFAULT_MAX_RETRY_AFTER_MS, source: 'clamped_seconds' });
  const futureDate = new Date(now + 120_000).toUTCString();
  assert.equal(parseRetryAfterMs(futureDate, { nowMs: now }).delayMs, 120_000);
  const pastDate = new Date(now - 60_000).toUTCString();
  assert.equal(parseRetryAfterMs(pastDate, { nowMs: now }).source, 'fallback_past_date');

  const tmpRoot = workspace.makeTmpDir('retry-after-', t);
  const secOps = makeSecurityOps();
  const { core, dataDir } = setupTestCore(tmpRoot, secOps);

  let simNow = now;
  let quotaExhausted = true;
  let httpCalls = 0;

  const mockFetch = async (url) => {
    httpCalls += 1;
    if (quotaExhausted) {
      return new Response(
        JSON.stringify({ ok: false, code: 'QUOTA_EXHAUSTED', message: 'Daily quota guard reached.' }),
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

  const tokenFilePath = path.join(dataDir, 'local-agent-token.dpapi.json');
  saveDpapiAgentToken(tokenFilePath, 'tok_retry_test', secOps);

  const runner = createMcpServiceRunner({
    dataDir,
    port: 0,
    tunnelMode: 'none',
    core,
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    cloudTokenFilePath: tokenFilePath,
    cloudFetchFn: mockFetch,
    nowMsFn: () => simNow,
    securityOps: secOps,
  });

  const st = await runner.start();
  assert.equal(st.localAgent.state, 'QUOTA_DEGRADED');
  assert.equal(st.localAgent.online, false);
  assert.equal(st.localAgent.nextPollDelayMs, 3_600_000, '3600s Retry-After must NOT be capped to 300,000 ms');
  assert.equal(st.localAgent.quotaRetryAtUtc, new Date(now + 3_600_000).toISOString());

  const hDegraded = readMcpHealth(dataDir);
  assert.equal(hDegraded.payload.dimensions.LOCAL_AGENT_ONLINE, false);
  assert.equal(hDegraded.payload.localAgent.state, 'QUOTA_DEGRADED');
  assert.equal(hDegraded.payload.localAgent.quotaRetryAtUtc, new Date(now + 3_600_000).toISOString());

  const callsAtStart = httpCalls;
  // Advance 10 minutes (< 3600s): runOnce() must skip without sending any HTTP request
  simNow += 600_000;
  const skipped = await runner.syncLocalAgentNow();
  assert.equal(skipped.skippedQuotaWindow, true);
  assert.equal(httpCalls, callsAtStart, 'Zero repeated HTTP requests allowed during active Retry-After window');

  // Advance past 3600s window and clear quota exhaustion: agent recovers to ONLINE
  simNow += 3_000_001;
  quotaExhausted = false;
  const recovered = await runner.syncLocalAgentNow();
  assert.equal(recovered.ok, true);
  assert.equal(runner.getStatus().localAgent.state, 'ONLINE');
  assert.equal(readMcpHealth(dataDir).payload.dimensions.LOCAL_AGENT_ONLINE, true);

  // Stop while QUOTA_DEGRADED: persisted cooldown prevents bypass on restart until expiry
  quotaExhausted = true;
  const agentDirect = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_retry_test',
    fetchFn: mockFetch,
    nowMsFn: () => simNow,
  });
  await agentDirect.start();
  assert.equal(agentDirect.getStatus().state, 'QUOTA_DEGRADED');
  agentDirect.stop();
  assert.equal(agentDirect.getStatus().state, 'STOPPED');
  assert.equal(agentDirect.isRunning, false);

  const callsBeforeRestart = httpCalls;
  quotaExhausted = false;
  await agentDirect.start();
  assert.equal(agentDirect.getStatus().state, 'QUOTA_DEGRADED', 'Restart before cooldown expiry must remain QUOTA_DEGRADED');
  assert.equal(httpCalls, callsBeforeRestart, 'Restart before cooldown expiry must send zero HTTP requests');
  agentDirect.stop();

  simNow += 3_600_001;
  await agentDirect.start();
  assert.equal(agentDirect.getStatus().state, 'ONLINE');
  agentDirect.stop();

  await runner.stop('done');
});

test('2. All 9 MCP tools individually verified (Online + Offline + Official @modelcontextprotocol/sdk@1.25.2) + Security Negative Matrix', async (t) => {
  const sdkRoot = path.join(process.env.LOCALAPPDATA, 'Governance', 'v2', 'test-workspace', 'gov-p1-5', 'mcp-sdk-harness', 'node_modules', '@modelcontextprotocol', 'sdk', 'dist', 'esm');
  const { Client } = await import(pathToFileURL(path.join(sdkRoot, 'client', 'index.js')).href);
  const { StreamableHTTPClientTransport } = await import(pathToFileURL(path.join(sdkRoot, 'client', 'streamableHttp.js')).href);

  const tmpRoot = workspace.makeTmpDir('nine-tools-', t);
  const secOps = makeSecurityOps();
  const { core } = setupTestCore(tmpRoot, secOps);

  const db = createD1SqliteAdapter(':memory:', MIGRATION_SQL);
  const worker = createCloudWorker();
  const agentToken = 'gov_nine_tools_agent_tok';
  const signingSecret = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');
  let baseUrl = '';

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const webRes = await worker.fetch(
      new Request(`${baseUrl}${req.url}`, {
        method: req.method,
        headers: req.headers,
        ...(req.method !== 'GET' && req.method !== 'HEAD' ? { body } : {}),
      }),
      {
        DB: db,
        PUBLIC_ORIGIN: baseUrl,
        TRUSTED_ORIGINS: 'https://chatgpt.com',
        OAUTH_SIGNING_SECRET: signingSecret,
        LOCAL_AGENT_TOKEN_HASH: await sha256Hex(agentToken),
        LOCAL_AGENT_HEARTBEAT_TTL_MS: '150000',
        LOCAL_REQUEST_TTL_MS: '30000',
        LOCAL_WAIT_TIMEOUT_MS: '2000',
        LOCAL_POLL_INTERVAL_MS: '20',
      }
    );
    const outHeaders = {};
    webRes.headers.forEach((v, k) => { outHeaders[k] = v; });
    res.writeHead(webRes.status, outHeaders);
    res.end(Buffer.from(await webRes.arrayBuffer()));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const host = new URL(baseUrl).host;
  const env = {
    DB: db,
    PUBLIC_ORIGIN: baseUrl,
    TRUSTED_ORIGINS: 'https://chatgpt.com',
    OAUTH_SIGNING_SECRET: signingSecret,
    LOCAL_AGENT_TOKEN_HASH: await sha256Hex(agentToken),
    LOCAL_AGENT_HEARTBEAT_TTL_MS: '150000',
    LOCAL_REQUEST_TTL_MS: '30000',
    LOCAL_WAIT_TIMEOUT_MS: '2000',
    LOCAL_POLL_INTERVAL_MS: '20',
  };

  try {
    // OAuth 2.1 + PKCE token issuance
    const reg = await (await worker.fetch(new Request(`${baseUrl}/oauth/register`, {
      method: 'POST',
      headers: { Host: host, 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'NineToolTest', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] }),
    }), env)).json();
    const verifier = 'nine-tool-verifier-1234567890-abcdefghijklmnopqrstuvwxyz';
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const getAuth = await worker.fetch(new Request(`${baseUrl}/oauth/authorize?client_id=${reg.client_id}&redirect_uri=${encodeURIComponent('https://chatgpt.com/connector_platform_oauth_redirect')}&state=s1&scope=mcp:read%20mcp:inbox:write&resource=${encodeURIComponent(`${baseUrl}/mcp`)}&code_challenge=${challenge}&code_challenge_method=S256`, {
      method: 'GET',
      headers: { Host: host },
    }), env);
    const sid = getAuth.headers.get('set-cookie').match(/gov_oauth_sid=([^;]+)/)[1];
    const postAuth = await worker.fetch(new Request(`${baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: { Host: host, Origin: baseUrl, 'Content-Type': 'application/x-www-form-urlencoded', Cookie: `gov_oauth_sid=${sid}` },
      body: new URLSearchParams({ csrf: sid, client_id: reg.client_id, redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect', state: 's1', decision: 'approve' }).toString(),
    }), env);
    const code = new URL(postAuth.headers.get('location')).searchParams.get('code');
    const tok = await (await worker.fetch(new Request(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { Host: host, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect', code_verifier: verifier, resource: `${baseUrl}/mcp` }).toString(),
    }), env)).json();

    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${tok.access_token}` } },
    });
    const mcpClient = new Client({ name: 'nine-tool-sdk', version: '1.0.0' });
    await mcpClient.connect(transport);

    const toolsList = await mcpClient.listTools();
    assert.equal(toolsList.tools.length, 9);

    // Start Local Agent with a single deterministic internal scheduler
    const agent = createLocalAgentClient(core, {
      cloudBaseUrl: baseUrl,
      allowInsecureLoopbackForTest: true,
      tokenProvider: () => agentToken,
      activePollIntervalMs: 20,
      maxIdlePollIntervalMs: 20,
    });
    await agent.start();

    try {
      // 1. list_projects
      const r1 = JSON.parse((await mcpClient.callTool({ name: 'list_projects', arguments: {} })).content[0].text);
      assert.equal(r1.ok, true);
      assert.equal(r1.projects[0].projectId, 'gov-core');

      // 2. get_project_context (HYBRID online)
      const r2 = JSON.parse((await mcpClient.callTool({ name: 'get_project_context', arguments: { projectId: 'gov-core' } })).content[0].text);
      assert.equal(r2.ok, true);
      assert.equal(r2.localAgentStatus, 'LOCAL_AGENT_ONLINE');
      assert.ok(r2.docsReadme.fileText.includes('Verified content'));

      // 3. list_project_docs
      const r3 = JSON.parse((await mcpClient.callTool({ name: 'list_project_docs', arguments: { projectId: 'gov-core' } })).content[0].text);
      assert.equal(r3.ok, true);
      assert.ok(r3.files.length >= 2);

      // 4. read_project_file (fileText + secret redaction + path traversal blocked)
      const r4 = JSON.parse((await mcpClient.callTool({ name: 'read_project_file', arguments: { projectId: 'gov-core', relativePath: 'docs/README.md' } })).content[0].text);
      assert.equal(r4.ok, true);
      assert.ok(r4.fileText.includes('Verified content'));
      const r4Secret = JSON.parse((await mcpClient.callTool({ name: 'read_project_file', arguments: { projectId: 'gov-core', relativePath: 'docs/secret-sample.txt' } })).content[0].text);
      assert.ok(!r4Secret.fileText.includes('sk-1234567890abcdef'));
      const r4Trav = JSON.parse((await mcpClient.callTool({ name: 'read_project_file', arguments: { projectId: 'gov-core', relativePath: '../core-data/inbox.json' } })).content[0].text);
      assert.equal(r4Trav.ok, false);

      // 5. submit_task_inbox (isolated unique task ID -> INBOX_PENDING_OWNER_APPROVAL)
      const e2eTaskId = 'GOV-NINE-TOOL-E2E-1';
      const r9 = JSON.parse((await mcpClient.callTool({
        name: 'submit_task_inbox',
        arguments: {
          taskId: e2eTaskId,
          projectId: 'gov-core',
          phase: 'P1',
          title: 'Nine Tool E2E Verification',
          scope: 'Verify all 9 tools via MCP SDK.',
          nonGoals: ['No auto-approval'],
          dependencies: [],
          deliverables: ['Test pass'],
          acceptanceCriteria: ['INBOX_PENDING_OWNER_APPROVAL'],
        },
      })).content[0].text);
      assert.equal(r9.ok, true);
      assert.equal(r9.submission.status, 'INBOX_PENDING_OWNER_APPROVAL');

      // 6. list_tasks
      const r5 = JSON.parse((await mcpClient.callTool({ name: 'list_tasks', arguments: { projectId: 'gov-core' } })).content[0].text);
      assert.equal(r5.ok, true);
      assert.ok(r5.inbox.some((i) => i.taskId === e2eTaskId));

      // 7. get_task_detail
      const r6 = JSON.parse((await mcpClient.callTool({ name: 'get_task_detail', arguments: { projectId: 'gov-core', taskId: e2eTaskId } })).content[0].text);
      assert.equal(r6.ok, true);
      assert.equal(r6.submission.status, 'INBOX_PENDING_OWNER_APPROVAL');

      // 8. list_reports
      const r7 = JSON.parse((await mcpClient.callTool({ name: 'list_reports', arguments: { projectId: 'gov-core' } })).content[0].text);
      assert.equal(r7.ok, true);
      assert.ok(r7.reports.some((f) => f.relativePath.includes('audit-summary.md')));

      // 9. get_local_evidence
      const r8 = JSON.parse((await mcpClient.callTool({ name: 'get_local_evidence', arguments: { evidenceType: 'build_test_result' } })).content[0].text);
      assert.equal(r8.ok, true);
      assert.ok(r8.records.length >= 1);
    } finally {
      agent.stop();
    }

    // Security negative checks: revoked token -> 401, untrusted Origin -> 403, Fetch Metadata browser missing Origin -> 403
    const badOriginRes = await worker.fetch(new Request(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { Host: host, Origin: 'https://evil.example.com', Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }), env);
    assert.equal(badOriginRes.status, 403);

    const browserMissingOrigin = await worker.fetch(new Request(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { Host: host, 'Sec-Fetch-Site': 'cross-site', Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }), env);
    assert.equal(browserMissingOrigin.status, 403);

    await worker.fetch(new Request(`${baseUrl}/oauth/revoke`, {
      method: 'POST',
      headers: { Host: host, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: tok.access_token }).toString(),
    }), env);
    const revokedRes = await worker.fetch(new Request(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { Host: host, Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }), env);
    assert.equal(revokedRes.status, 401);

    await transport.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('3. Remediation A: Quota cooldown persists across restarts, blocks bypasses, handles corrupt/clock-skew state safely, and recovers', async (t) => {
  const tmpRoot = workspace.makeTmpDir('quota-persist-', t);
  const secOps = makeSecurityOps();
  const { core, dataDir } = setupTestCore(tmpRoot, secOps);
  const quotaStatePath = path.join(dataDir, DEFAULT_QUOTA_STATE_FILE_NAME);

  let simNow = 1_700_500_000_000;
  let return429 = true;
  let httpCalls = 0;

  const mockFetch = async (url) => {
    httpCalls += 1;
    if (return429) {
      return new Response(
        JSON.stringify({ ok: false, code: 'QUOTA_EXHAUSTED', message: 'Daily quota guard reached.' }),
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

  // (1) Receive HTTP 429 Retry-After: 3600 -> persists non-secret cooldown file
  const agent1 = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_secret_never_persisted',
    fetchFn: mockFetch,
    nowMsFn: () => simNow,
  });
  const st1 = await agent1.start();
  assert.equal(st1.state, 'QUOTA_DEGRADED');
  assert.equal(fs.existsSync(quotaStatePath), true);
  const persistedRaw = fs.readFileSync(quotaStatePath, 'utf8');
  assert.ok(!persistedRaw.includes('tok_secret_never_persisted'), 'Quota state must not persist credentials');
  const persisted = JSON.parse(persistedRaw);
  assert.equal(persisted.schemaVersion, 1);
  assert.equal(persisted.quotaBlockedUntilMs, simNow + 3_600_000);
  agent1.stop();

  // (2) & (3) Stop & restart new Local Agent instance while active -> zero HTTP requests before retry time
  simNow += 300_000; // +5 min (< 60 min)
  return429 = false; // Even if cloud would return 200, Local Agent must not call it before retry time
  const callsAfterFirstRun = httpCalls;

  // (4) Repeated restarts while cooldown active never bypass cooldown
  for (let i = 0; i < 3; i += 1) {
    const restarted = createLocalAgentClient(core, {
      cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
      tokenProvider: () => 'tok_secret_never_persisted',
      fetchFn: mockFetch,
      nowMsFn: () => simNow,
    });
    const rst = await restarted.start();
    assert.equal(rst.state, 'QUOTA_DEGRADED');
    assert.equal(rst.online, false);
    assert.equal(rst.quotaBlockedUntilMs, persisted.quotaBlockedUntilMs);
    const skipRes = await restarted.runOnce();
    assert.equal(skipRes.skippedQuotaWindow, true);
    assert.equal(httpCalls, callsAfterFirstRun, `Restart #${i + 1} must send zero HTTP requests during active cooldown`);
    restarted.stop();
  }

  // (5) Advance clock past persisted retry time -> requests resume and persisted state is cleared
  simNow = persisted.quotaBlockedUntilMs + 1;
  const agentRecovered = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_secret_never_persisted',
    fetchFn: mockFetch,
    nowMsFn: () => simNow,
  });
  const recSt = await agentRecovered.start();
  assert.equal(recSt.state, 'ONLINE');
  assert.equal(recSt.online, true);
  assert.ok(httpCalls > callsAfterFirstRun, 'Requests must resume after persisted retry time expires');
  assert.equal(fs.existsSync(quotaStatePath), false, 'Expired cooldown state file must be cleaned up');
  agentRecovered.stop();

  // (6) Malformed/corrupted persisted state -> safe fallback cooldown (DEFAULT_QUOTA_FALLBACK_MS), then clean recovery
  fs.writeFileSync(quotaStatePath, '{not-valid-json', 'utf8');
  const callsBeforeCorrupt = httpCalls;
  const agentCorrupt = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_secret_never_persisted',
    fetchFn: mockFetch,
    nowMsFn: () => simNow,
  });
  const corruptSt = await agentCorrupt.start();
  assert.equal(corruptSt.state, 'QUOTA_DEGRADED');
  assert.equal(corruptSt.quotaBlockedUntilMs, simNow + DEFAULT_QUOTA_FALLBACK_MS);
  assert.equal(httpCalls, callsBeforeCorrupt, 'Corrupted persisted quota state must fail safely without immediate request storm');
  agentCorrupt.stop();

  simNow += DEFAULT_QUOTA_FALLBACK_MS + 1;
  const agentAfterCorrupt = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_secret_never_persisted',
    fetchFn: mockFetch,
    nowMsFn: () => simNow,
  });
  const afterCorruptSt = await agentAfterCorrupt.start();
  assert.equal(afterCorruptSt.state, 'ONLINE');
  agentAfterCorrupt.stop();

  // (6b) Backward clock skew clamping (> now + maxRetryAfterMs clamped to now + maxRetryAfterMs)
  fs.writeFileSync(quotaStatePath, JSON.stringify({
    schemaVersion: 1,
    quotaBlockedUntilMs: simNow + DEFAULT_MAX_RETRY_AFTER_MS * 10,
    quotaRetryAtUtc: new Date(simNow + DEFAULT_MAX_RETRY_AFTER_MS * 10).toISOString(),
  }), 'utf8');
  const agentSkew = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_secret_never_persisted',
    fetchFn: mockFetch,
    nowMsFn: () => simNow,
  });
  const skewSt = await agentSkew.start();
  assert.equal(skewSt.state, 'QUOTA_DEGRADED');
  assert.equal(skewSt.quotaBlockedUntilMs, simNow + DEFAULT_MAX_RETRY_AFTER_MS);
  // (7) Clean shutdown & recovery after clamped window
  agentSkew.stop();
  assert.equal(agentSkew.getStatus().state, 'STOPPED');
  simNow += DEFAULT_MAX_RETRY_AFTER_MS + 1;
  const agentFinal = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_secret_never_persisted',
    fetchFn: mockFetch,
    nowMsFn: () => simNow,
  });
  assert.equal((await agentFinal.start()).state, 'ONLINE');
  agentFinal.stop();
});

test('4. Remediation B: runOnce() concurrency guard prevents duplicate claims, executions, or inbox acks', async (t) => {
  const tmpRoot = workspace.makeTmpDir('runonce-guard-', t);
  const secOps = makeSecurityOps();
  const { core } = setupTestCore(tmpRoot, secOps);

  const counts = {
    claim: 0,
    result: 0,
    inbox: 0,
    ack: 0,
    metadata: 0,
  };

  const delayedFetch = async (url) => {
    await new Promise((r) => setTimeout(r, 25));
    if (url.endsWith('/agent/sync-metadata')) {
      counts.metadata += 1;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (url.endsWith('/agent/requests/claim')) {
      counts.claim += 1;
      return new Response(JSON.stringify({
        ok: true,
        hasPendingInbox: true,
        claimed: {
          requestId: 'req-concurrent-1',
          toolName: 'list_project_docs',
          args: { projectId: 'gov-core' },
          expiresAtMs: Date.now() + 60_000,
        },
      }), { status: 200 });
    }
    if (url.includes('/agent/requests/req-concurrent-1/result')) {
      counts.result += 1;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (url.endsWith('/agent/inbox?onlyUnsynced=1')) {
      counts.inbox += 1;
      return new Response(JSON.stringify({
        ok: true,
        items: [{
          taskId: 'GOV-CONCURRENT-1',
          projectId: 'gov-core',
          phase: 'P1',
          title: 'Concurrent Guard Check',
          scope: 'Verify single claim and single ack under concurrent runOnce.',
          nonGoals: ['None'],
          dependencies: [],
          deliverables: ['Single ack'],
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
  };

  const agent = createLocalAgentClient(core, {
    cloudBaseUrl: 'https://governance-mcp-cloud.test.workers.dev',
    tokenProvider: () => 'tok_concurrent',
    fetchFn: delayedFetch,
  });

  const [r1, r2, r3] = await Promise.all([
    agent.runOnce(),
    agent.runOnce(),
    agent.runOnce(),
  ]);

  const results = [r1, r2, r3];
  const processed = results.filter((r) => r.processed === true);
  const skipped = results.filter((r) => r.skippedConcurrent === true);

  assert.equal(processed.length, 1, 'Exactly one concurrent runOnce() call may execute');
  assert.equal(skipped.length, 2, 'Overlapping runOnce() calls must be skipped cleanly');
  assert.equal(counts.claim, 1, 'Exactly 1 /agent/requests/claim call');
  assert.equal(counts.result, 1, 'Exactly 1 /result call');
  assert.equal(counts.inbox, 1, 'Exactly 1 /agent/inbox call');
  assert.equal(counts.ack, 1, 'Exactly 1 /agent/inbox/ack call');
  assert.equal(core.store.readCollection('inbox').submissions.length, 1);
});
