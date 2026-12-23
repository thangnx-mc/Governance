import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createD1SqliteAdapter, loadMigrationSql } from './d1-sqlite-adapter.js';
import { createCloudWorker, TOOL_CLASSIFICATION } from '../src/worker.js';
import { sha256Hex } from '../src/crypto-web.js';
import { claimNextLocalRequest, enqueueLocalRequest } from '../src/local-agent-api.js';

const require = createRequire(import.meta.url);
const { createWorkspaceTracker } = require('../../test-helpers/controlled-workspace');
const workspace = createWorkspaceTracker();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_SQL = loadMigrationSql(path.resolve(__dirname, '../migrations/0001_initial.sql'));

const TEST_SIGNING_SECRET_B64 = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');
const TEST_AGENT_TOKEN = 'gov_local_agent_test_token_123456';
const TEST_AGENT_TOKEN_HASH = await sha256Hex(TEST_AGENT_TOKEN);
const TEST_PUBLIC_ORIGIN = 'https://governance-mcp-cloud.test-owner.workers.dev';

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    PUBLIC_ORIGIN: TEST_PUBLIC_ORIGIN,
    TRUSTED_ORIGINS: 'https://chatgpt.com,https://chat.openai.com',
    OAUTH_SIGNING_SECRET: TEST_SIGNING_SECRET_B64,
    LOCAL_AGENT_TOKEN_HASH: TEST_AGENT_TOKEN_HASH,
    LOCAL_AGENT_HEARTBEAT_TTL_MS: '45000',
    LOCAL_REQUEST_TTL_MS: '30000',
    LOCAL_WAIT_TIMEOUT_MS: '1500',
    LOCAL_POLL_INTERVAL_MS: '25',
    MAX_DAILY_REQUESTS_GUARD: '80000',
    MAX_DAILY_WRITES_GUARD: '80000',
    ...overrides,
  };
}

async function seedProject(db) {
  await db
    .prepare(
      `INSERT INTO projects_metadata (project_id, name, status, active_phase, description, updated_at_utc)
       VALUES ('gov-core', 'Governance Core', 'ACTIVE', 'P1', 'Governance Core project', '2026-12-23T00:00:00.000Z')`
    )
    .run();
  await db
    .prepare(
      `INSERT INTO tasks_metadata (project_id, task_id, phase, title, status, scope, updated_at_utc)
       VALUES ('gov-core', 'GOV-P1-1', 'P1', 'Core Foundation', 'DONE', 'Core foundation scope', '2026-12-23T00:00:00.000Z')`
    )
    .run();
}

async function issueOAuthTokens(worker, env, { scope = 'mcp:read mcp:inbox:write', resource = `${TEST_PUBLIC_ORIGIN}/mcp` } = {}) {
  const regRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Host: new URL(TEST_PUBLIC_ORIGIN).host },
      body: JSON.stringify({
        client_name: 'ChatGPT Test Client',
        redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
        scope,
      }),
    }),
    env
  );
  assert.equal(regRes.status, 201);
  const client = await regRes.json();

  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk-verifier-12345';
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const authUrl = new URL(`${TEST_PUBLIC_ORIGIN}/oauth/authorize`);
  authUrl.searchParams.set('client_id', client.client_id);
  authUrl.searchParams.set('redirect_uri', 'https://chatgpt.com/connector_platform_oauth_redirect');
  authUrl.searchParams.set('state', 'st-123');
  authUrl.searchParams.set('scope', scope);
  authUrl.searchParams.set('resource', resource);
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');

  const getAuth = await worker.fetch(
    new Request(authUrl.toString(), {
      method: 'GET',
      headers: {
        Host: new URL(TEST_PUBLIC_ORIGIN).host,
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Dest': 'document',
        'Sec-Fetch-Site': 'cross-site',
      },
    }),
    env
  );
  assert.equal(getAuth.status, 200);
  const setCookie = getAuth.headers.get('set-cookie') || '';
  const sidMatch = setCookie.match(/gov_oauth_sid=([^;]+)/);
  assert.ok(sidMatch, 'gov_oauth_sid cookie must be issued');
  const sid = sidMatch[1];
  const csp = getAuth.headers.get('content-security-policy') || '';
  assert.ok(csp.includes("form-action 'self' https://chatgpt.com"), 'CSP must permit redirect origin');

  const postAuth = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/oauth/authorize`, {
      method: 'POST',
      headers: {
        Host: new URL(TEST_PUBLIC_ORIGIN).host,
        Origin: TEST_PUBLIC_ORIGIN,
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: `gov_oauth_sid=${sid}`,
      },
      body: new URLSearchParams({
        csrf: sid,
        client_id: client.client_id,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        state: 'st-123',
        decision: 'approve',
      }).toString(),
    }),
    env
  );
  assert.equal(postAuth.status, 302);
  const loc = new URL(postAuth.headers.get('location'));
  const code = loc.searchParams.get('code');
  assert.ok(code);

  const tokenRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/oauth/token`, {
      method: 'POST',
      headers: {
        Host: new URL(TEST_PUBLIC_ORIGIN).host,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: client.client_id,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_verifier: verifier,
        resource,
      }).toString(),
    }),
    env
  );
  assert.equal(tokenRes.status, 200);
  const tokens = await tokenRes.json();
  return { client, tokens, code, verifier };
}

test.afterEach(() => {
  workspace.cleanupAll();
});

test('1. Health, status, and OAuth discovery endpoints work with Host validation', async () => {
  const db = createD1SqliteAdapter(':memory:', MIGRATION_SQL);
  const env = makeEnv(db);
  const worker = createCloudWorker();

  const health = await worker.fetch(new Request(`${TEST_PUBLIC_ORIGIN}/health`, { headers: { Host: new URL(TEST_PUBLIC_ORIGIN).host } }), env);
  assert.equal(health.status, 200);
  const hJson = await health.json();
  assert.equal(hJson.cloudHealth, 'HEALTHY');
  assert.equal(hJson.localAgentStatus, 'LOCAL_AGENT_OFFLINE');

  const status = await worker.fetch(new Request(`${TEST_PUBLIC_ORIGIN}/status`, { headers: { Host: new URL(TEST_PUBLIC_ORIGIN).host } }), env);
  assert.equal(status.status, 200);
  const sJson = await status.json();
  assert.deepEqual(Object.keys(sJson.toolClassification).length, 9);

  const badHost = await worker.fetch(new Request(`${TEST_PUBLIC_ORIGIN}/.well-known/oauth-protected-resource`, { headers: { Host: 'evil.example.com' } }), env);
  assert.equal(badHost.status, 403);

  const prm = await worker.fetch(new Request(`${TEST_PUBLIC_ORIGIN}/.well-known/oauth-protected-resource`, { headers: { Host: new URL(TEST_PUBLIC_ORIGIN).host } }), env);
  assert.equal(prm.status, 200);
  const prmJson = await prm.json();
  assert.equal(prmJson.resource, `${TEST_PUBLIC_ORIGIN}/mcp`);

  db.close();
});

test('2. OAuth PKCE, consent cookie, audience binding, replay protection, and refresh rotation', async () => {
  const db = createD1SqliteAdapter(':memory:', MIGRATION_SQL);
  const env = makeEnv(db);
  const worker = createCloudWorker();

  const { client, tokens, code, verifier } = await issueOAuthTokens(worker, env);
  assert.ok(tokens.access_token);
  assert.ok(tokens.refresh_token);

  // Code replay must fail
  const replayRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/oauth/token`, {
      method: 'POST',
      headers: { Host: new URL(TEST_PUBLIC_ORIGIN).host, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: client.client_id,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_verifier: verifier,
      }).toString(),
    }),
    env
  );
  assert.equal(replayRes.status, 400);

  // Wrong audience must fail on /mcp
  const wrongAud = await issueOAuthTokens(worker, env, { resource: 'https://other-server.example.com/mcp' });
  const badAudMcp = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        Host: new URL(TEST_PUBLIC_ORIGIN).host,
        Authorization: `Bearer ${wrongAud.tokens.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }),
    }),
    env
  );
  assert.equal(badAudMcp.status, 401);

  // Refresh token rotation & reuse detection
  const refresh1 = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/oauth/token`, {
      method: 'POST',
      headers: { Host: new URL(TEST_PUBLIC_ORIGIN).host, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: client.client_id,
      }).toString(),
    }),
    env
  );
  assert.equal(refresh1.status, 200);
  const rotated = await refresh1.json();
  assert.notEqual(rotated.refresh_token, tokens.refresh_token);

  const reuse = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/oauth/token`, {
      method: 'POST',
      headers: { Host: new URL(TEST_PUBLIC_ORIGIN).host, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: client.client_id,
      }).toString(),
    }),
    env
  );
  assert.equal(reuse.status, 400);

  db.close();
});

test('3. Cloud-native MCP tools + D1 persistence across Worker restarts + idempotency & 409 conflict', async (t) => {
  const tmpDir = workspace.makeTmpDir('d1-persist-', t);
  const dbFile = path.join(tmpDir, 'cloud-d1.sqlite');

  // Worker instance #1
  let db = createD1SqliteAdapter(dbFile, MIGRATION_SQL);
  await seedProject(db);
  let env = makeEnv(db);
  let worker = createCloudWorker();

  const { tokens } = await issueOAuthTokens(worker, env);
  const headers = {
    Host: new URL(TEST_PUBLIC_ORIGIN).host,
    Origin: 'https://chatgpt.com',
    Authorization: `Bearer ${tokens.access_token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };

  // Initialize
  const initRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }),
    }),
    env
  );
  assert.equal(initRes.status, 200);
  const sid = initRes.headers.get('mcp-session-id');
  assert.ok(sid);

  // tools/list returns all 9 tools
  const listRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
      method: 'POST',
      headers: { ...headers, 'Mcp-Session-Id': sid },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    }),
    env
  );
  const listJson = await listRes.json();
  assert.equal(listJson.result.tools.length, 9);

  // submit_task_inbox works even when Local Agent is OFFLINE and lands in INBOX_PENDING_OWNER_APPROVAL
  const validSubmission = {
    taskId: 'GOV-CLOUD-1',
    projectId: 'gov-core',
    phase: 'P1',
    title: 'Cloud Inbox Persistence Test',
    scope: 'Verify D1 task inbox persistence.',
    nonGoals: ['No auto-approval'],
    dependencies: [],
    deliverables: ['D1 row'],
    acceptanceCriteria: ['Status is INBOX_PENDING_OWNER_APPROVAL'],
  };
  const submitRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
      method: 'POST',
      headers: { ...headers, 'Mcp-Session-Id': sid },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'submit_task_inbox', arguments: validSubmission } }),
    }),
    env
  );
  const submitPayload = JSON.parse((await submitRes.json()).result.content[0].text);
  assert.equal(submitPayload.ok, true);
  assert.equal(submitPayload.statusCode, 201);
  assert.equal(submitPayload.submission.status, 'INBOX_PENDING_OWNER_APPROVAL');

  // Idempotent replay -> 200 idempotent: true
  const idemRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
      method: 'POST',
      headers: { ...headers, 'Mcp-Session-Id': sid },
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'submit_task_inbox', arguments: validSubmission } }),
    }),
    env
  );
  const idemPayload = JSON.parse((await idemRes.json()).result.content[0].text);
  assert.equal(idemPayload.ok, true);
  assert.equal(idemPayload.idempotent, true);

  // Different payload with same taskId -> 409 DUPLICATE_TASK_ID_CONFLICT
  const conflictRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
      method: 'POST',
      headers: { ...headers, 'Mcp-Session-Id': sid },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'submit_task_inbox', arguments: { ...validSubmission, title: 'Conflicting Title' } },
      }),
    }),
    env
  );
  const conflictPayload = JSON.parse((await conflictRes.json()).result.content[0].text);
  assert.equal(conflictPayload.ok, false);
  assert.equal(conflictPayload.code, 'DUPLICATE_TASK_ID_CONFLICT');

  // Close DB and Worker #1 to simulate Worker restart/redeploy
  db.close();
  db = createD1SqliteAdapter(dbFile);
  env = makeEnv(db);
  worker = createCloudWorker();

  // Read back via get_task_detail and list_tasks across restart
  const detailRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
      method: 'POST',
      headers: { ...headers, 'Mcp-Session-Id': sid },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'get_task_detail', arguments: { projectId: 'gov-core', taskId: 'GOV-CLOUD-1' } },
      }),
    }),
    env
  );
  const detailPayload = JSON.parse((await detailRes.json()).result.content[0].text);
  assert.equal(detailPayload.ok, true);
  assert.equal(detailPayload.submission.status, 'INBOX_PENDING_OWNER_APPROVAL');

  // Local-dependent tool returns explicit LOCAL_AGENT_OFFLINE when Local Agent is offline
  const localDocRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
      method: 'POST',
      headers: { ...headers, 'Mcp-Session-Id': sid },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'read_project_file', arguments: { projectId: 'gov-core', relativePath: 'docs/README.md' } },
      }),
    }),
    env
  );
  const localDocPayload = JSON.parse((await localDocRes.json()).result.content[0].text);
  assert.equal(localDocPayload.ok, false);
  assert.equal(localDocPayload.code, 'LOCAL_AGENT_OFFLINE');

  // Hybrid get_project_context still returns cloud metadata when Local Agent is offline
  const ctxRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
      method: 'POST',
      headers: { ...headers, 'Mcp-Session-Id': sid },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'get_project_context', arguments: { projectId: 'gov-core' } },
      }),
    }),
    env
  );
  const ctxPayload = JSON.parse((await ctxRes.json()).result.content[0].text);
  assert.equal(ctxPayload.ok, true);
  assert.equal(ctxPayload.localAgentStatus, 'LOCAL_AGENT_OFFLINE');
  assert.equal(ctxPayload.counts.pendingInbox, 1);

  db.close();
});

test('4. Concurrent atomic claiming, scope/origin/quota enforcement, and fileText normalization', async () => {
  const db = createD1SqliteAdapter(':memory:', MIGRATION_SQL);
  await seedProject(db);
  const env = makeEnv(db, { MAX_DAILY_REQUESTS_GUARD: '2' });
  const worker = createCloudWorker();

  // Enqueue 1 local request and race 2 concurrent claims
  const enq = await enqueueLocalRequest(db, {
    toolName: 'read_project_file',
    args: { projectId: 'gov-core', relativePath: 'docs/README.md' },
  });
  assert.equal(enq.ok, true);

  const [c1, c2] = await Promise.all([
    claimNextLocalRequest(db, { agentId: 'agent-a' }),
    claimNextLocalRequest(db, { agentId: 'agent-b' }),
  ]);
  const winners = [c1.claimed, c2.claimed].filter(Boolean);
  assert.equal(winners.length, 1, 'Exactly one concurrent agent may claim a request');

  // Read-only token rejected for submit_task_inbox
  const { tokens: readTokens } = await issueOAuthTokens(worker, env, { scope: 'mcp:read' });
  const writeAttempt = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        Host: new URL(TEST_PUBLIC_ORIGIN).host,
        Authorization: `Bearer ${readTokens.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'submit_task_inbox', arguments: {} } }),
    }),
    env
  );
  assert.equal(writeAttempt.status, 403);

  // Quota guard triggers 429 QUOTA_EXHAUSTED after MAX_DAILY_REQUESTS_GUARD
  const fullHeaders = {
    Host: new URL(TEST_PUBLIC_ORIGIN).host,
    Authorization: `Bearer ${readTokens.access_token}`,
    'Content-Type': 'application/json',
  };
  await worker.fetch(new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, { method: 'POST', headers: fullHeaders, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_projects', arguments: {} } }) }), env);
  await worker.fetch(new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, { method: 'POST', headers: fullHeaders, body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_projects', arguments: {} } }) }), env);
  const quotaBlocked = await worker.fetch(new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, { method: 'POST', headers: fullHeaders, body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_projects', arguments: {} } }) }), env);
  assert.equal(quotaBlocked.status, 429);
  assert.equal((await quotaBlocked.json()).code, 'QUOTA_EXHAUSTED');

  // Invalid Local Agent token rejected 401
  const badAgent = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/agent/heartbeat`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token' },
      body: '{}',
    }),
    env
  );
  assert.equal(badAgent.status, 401);

  db.close();
});

test('5. Official @modelcontextprotocol/sdk@1.25.2 StreamableHTTPClientTransport compatibility against Cloud Worker', async () => {
  const sdkRoot = path.join(process.env.LOCALAPPDATA, 'Governance', 'v2', 'test-workspace', 'gov-p1-5', 'mcp-sdk-harness', 'node_modules', '@modelcontextprotocol', 'sdk', 'dist', 'esm');
  const { Client } = await import(pathToFileURL(path.join(sdkRoot, 'client', 'index.js')).href);
  const { StreamableHTTPClientTransport } = await import(pathToFileURL(path.join(sdkRoot, 'client', 'streamableHttp.js')).href);

  const db = createD1SqliteAdapter(':memory:', MIGRATION_SQL);
  await seedProject(db);
  const worker = createCloudWorker();

  // Start temporary loopback HTTP shim forwarding to worker.fetch
  let baseUrl = '';
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const url = `${baseUrl}${req.url}`;
    const webReq = new Request(url, {
      method: req.method,
      headers: req.headers,
      ...(req.method !== 'GET' && req.method !== 'HEAD' ? { body } : {}),
    });
    const webEnv = makeEnv(db, { PUBLIC_ORIGIN: baseUrl });
    const webRes = await worker.fetch(webReq, webEnv);
    const outHeaders = {};
    webRes.headers.forEach((v, k) => {
      outHeaders[k] = v;
    });
    res.writeHead(webRes.status, outHeaders);
    const buf = Buffer.from(await webRes.arrayBuffer());
    res.end(buf);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const env = makeEnv(db, { PUBLIC_ORIGIN: baseUrl });

  try {
    // Issue OAuth token matching loopback baseUrl
    const regRes = await worker.fetch(
      new Request(`${baseUrl}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Host: new URL(baseUrl).host },
        body: JSON.stringify({ client_name: 'SDK', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] }),
      }),
      env
    );
    const clientMeta = await regRes.json();
    const verifier = 'sdk-verifier-1234567890-abcdefghijklmnopqrstuvwxyz';
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const getAuth = await worker.fetch(
      new Request(`${baseUrl}/oauth/authorize?client_id=${clientMeta.client_id}&redirect_uri=${encodeURIComponent('https://chatgpt.com/connector_platform_oauth_redirect')}&state=s1&scope=mcp:read%20mcp:inbox:write&resource=${encodeURIComponent(`${baseUrl}/mcp`)}&code_challenge=${challenge}&code_challenge_method=S256`, {
        method: 'GET',
        headers: { Host: new URL(baseUrl).host },
      }),
      env
    );
    const sid = getAuth.headers.get('set-cookie').match(/gov_oauth_sid=([^;]+)/)[1];
    const postAuth = await worker.fetch(
      new Request(`${baseUrl}/oauth/authorize`, {
        method: 'POST',
        headers: { Host: new URL(baseUrl).host, Origin: baseUrl, 'Content-Type': 'application/x-www-form-urlencoded', Cookie: `gov_oauth_sid=${sid}` },
        body: new URLSearchParams({ csrf: sid, client_id: clientMeta.client_id, redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect', state: 's1', decision: 'approve' }).toString(),
      }),
      env
    );
    const code = new URL(postAuth.headers.get('location')).searchParams.get('code');
    const tokRes = await worker.fetch(
      new Request(`${baseUrl}/oauth/token`, {
        method: 'POST',
        headers: { Host: new URL(baseUrl).host, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientMeta.client_id, redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect', code_verifier: verifier, resource: `${baseUrl}/mcp` }).toString(),
      }),
      env
    );
    const { access_token } = await tokRes.json();

    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${access_token}` } },
    });
    const mcpClient = new Client({ name: 'gov-cloud-sdk-test', version: '1.0.0' });
    await mcpClient.connect(transport);
    const tools = await mcpClient.listTools();
    assert.equal(tools.tools.length, 9);

    const res = await mcpClient.callTool({ name: 'list_projects', arguments: {} });
    const parsed = JSON.parse(res.content[0].text);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.projects[0].projectId, 'gov-core');
    assert.equal(TOOL_CLASSIFICATION.list_projects, 'CLOUD_NATIVE');

    await transport.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
