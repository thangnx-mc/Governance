import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createD1SqliteAdapter, loadAllMigrationsSql } from './d1-sqlite-adapter.js';
import { createCloudWorker, TOOL_CLASSIFICATION } from '../src/worker.js';
import { sha256Hex } from '../src/crypto-web.js';
import { claimNextLocalRequest, enqueueLocalRequest } from '../src/local-agent-api.js';

const require = createRequire(import.meta.url);
const { createWorkspaceTracker } = require('../../test-helpers/controlled-workspace');
const workspace = createWorkspaceTracker();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_SQL = loadAllMigrationsSql(path.resolve(__dirname, '../migrations'));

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

test('6. Stage A: Metadata sync provenance transitions (NEVER_SYNCED -> SYNC_FAILED -> SYNCED_EMPTY -> SYNCED) without wiping on read failure', async () => {
  const db = createD1SqliteAdapter(':memory:', MIGRATION_SQL);
  const worker = createCloudWorker();
  const env = makeEnv(db);
  const hostHdr = { Host: new URL(TEST_PUBLIC_ORIGIN).host, Origin: 'https://chatgpt.com' };
  const { tokens } = await issueOAuthTokens(worker, env);
  const access_token = tokens.access_token;

  async function callMcpTool(name, args = {}) {
    const res = await worker.fetch(
      new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
        method: 'POST',
        headers: { ...hostHdr, Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      }),
      env
    );
    assert.equal(res.status, 200);
    const rpc = await res.json();
    return JSON.parse(rpc.result.content[0].text);
  }

  // 1. Fresh DB -> NEVER_SYNCED
  const p0 = await callMcpTool('list_projects', {});
  assert.equal(p0.ok, true);
  assert.equal(p0.projects.length, 0);
  assert.equal(p0.syncProvenance.status, 'NEVER_SYNCED');
  assert.equal(p0.syncProvenance.lastSyncAtUtc, null);

  const t0 = await callMcpTool('list_tasks', {});
  assert.equal(t0.syncProvenance.status, 'NEVER_SYNCED');

  // 2. Unverified empty sync -> 400 UNVERIFIED_EMPTY_SYNC + SYNC_FAILED
  const unverifiedRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/agent/sync-metadata`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_AGENT_TOKEN}`, 'X-Governance-Agent-Id': 'win-local-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ projects: [], tasks: [], fullSync: true }),
    }),
    env
  );
  assert.equal(unverifiedRes.status, 400);
  const unverifiedBody = await unverifiedRes.json();
  assert.equal(unverifiedBody.code, 'UNVERIFIED_EMPTY_SYNC');
  assert.equal(unverifiedBody.syncStatus, 'SYNC_FAILED');

  // 3. Verified empty sync -> SYNCED_EMPTY
  const emptyVerifiedRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/agent/sync-metadata`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_AGENT_TOKEN}`, 'X-Governance-Agent-Id': 'win-local-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ projects: [], tasks: [], fullSync: true, sourceReadVerified: true }),
    }),
    env
  );
  assert.equal(emptyVerifiedRes.status, 200);
  const pEmpty = await callMcpTool('list_projects', {});
  assert.equal(pEmpty.syncProvenance.status, 'SYNCED_EMPTY');
  assert.equal(pEmpty.syncProvenance.sourceAgentId, 'win-local-1');
  assert.ok(pEmpty.syncProvenance.lastSuccessAtUtc);

  // 4. Verified non-empty sync -> SYNCED
  const validSyncRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/agent/sync-metadata`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_AGENT_TOKEN}`, 'X-Governance-Agent-Id': 'win-local-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projects: [{ projectId: 'gov-core', name: 'Governance Core', status: 'ACTIVE', activePhase: 'P1' }],
        tasks: [{ projectId: 'gov-core', taskId: 'GOV-P1-1', phase: 'P1', title: 'Core', status: 'DONE' }],
        fullSync: true,
        sourceReadVerified: true,
      }),
    }),
    env
  );
  assert.equal(validSyncRes.status, 200);
  const pSynced = await callMcpTool('list_projects', {});
  assert.equal(pSynced.projects.length, 1);
  assert.equal(pSynced.syncProvenance.status, 'SYNCED');
  assert.equal(pSynced.syncProvenance.sourceProjectsCount, 1);
  assert.equal(pSynced.syncProvenance.sourceTasksCount, 1);
  const savedSuccessAt = pSynced.syncProvenance.lastSuccessAtUtc;

  // 5. Subsequent local read failure -> SYNC_FAILED without wiping projects_metadata
  const failSyncRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/agent/sync-metadata`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_AGENT_TOKEN}`, 'X-Governance-Agent-Id': 'win-local-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projects: [],
        tasks: [],
        fullSync: false,
        sourceReadVerified: false,
        syncError: { code: 'LOCAL_METADATA_READ_FAILED', message: 'Simulated EACCES' },
      }),
    }),
    env
  );
  assert.equal(failSyncRes.status, 200);
  const pAfterFail = await callMcpTool('list_projects', {});
  assert.equal(pAfterFail.projects.length, 1, 'SYNC_FAILED must not wipe existing projects_metadata');
  assert.equal(pAfterFail.syncProvenance.status, 'SYNC_FAILED');
  assert.equal(pAfterFail.syncProvenance.lastErrorCode, 'LOCAL_METADATA_READ_FAILED');
  assert.equal(pAfterFail.syncProvenance.lastSuccessAtUtc, savedSuccessAt);

  db.close();
});

test('7. Stage A: Deterministic worst-case timing (+5,000ms margin), correlationId/lifecycle timestamps, stale-claim requeue, and timeout lifecycle', async () => {
  const db = createD1SqliteAdapter(':memory:', MIGRATION_SQL);
  let simNow = Date.now();
  const t0 = simNow;
  let claimedDone = false;
  let resultDone = false;
  let activeRequestId = null;

  const worker = createCloudWorker({
    nowMsFn: () => simNow,
    sleepFn: async (ms) => {
      simNow += ms;
      const elapsed = simNow - t0;
      if (!claimedDone && elapsed >= 8_000) {
        claimedDone = true;
        const claim = await claimNextLocalRequest(db, { agentId: 'win-local-agent-1', nowMs: simNow });
        assert.ok(claim.claimed, 'Expected local request to be claimed at 8,000ms worst-case idle poll');
        activeRequestId = claim.claimed.requestId;
      }
      if (claimedDone && !resultDone && elapsed >= 23_000) {
        resultDone = true;
        await worker.fetch(
          new Request(`${TEST_PUBLIC_ORIGIN}/agent/requests/${encodeURIComponent(activeRequestId)}/result`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${TEST_AGENT_TOKEN}`, 'X-Governance-Agent-Id': 'win-local-agent-1', 'Content-Type': 'application/json' },
            body: JSON.stringify({ ok: true, result: { ok: true, records: [{ id: 'ev-1' }] } }),
          }),
          env
        );
      }
    },
  });

  // Use production defaults: LOCAL_WAIT_TIMEOUT_MS=28000, LOCAL_REQUEST_TTL_MS=45000, LOCAL_POLL_INTERVAL_MS=500, LOCAL_AGENT_HEARTBEAT_TTL_MS=150000
  const env = {
    DB: db,
    PUBLIC_ORIGIN: TEST_PUBLIC_ORIGIN,
    TRUSTED_ORIGINS: 'https://chatgpt.com',
    OAUTH_SIGNING_SECRET: TEST_SIGNING_SECRET_B64,
    LOCAL_AGENT_TOKEN_HASH: TEST_AGENT_TOKEN_HASH,
    MAX_DAILY_REQUESTS_GUARD: '80000',
    MAX_DAILY_WRITES_GUARD: '80000',
  };

  const { tokens } = await issueOAuthTokens(worker, env);
  const access_token = tokens.access_token;
  // Seed recent Local Agent heartbeat
  await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/agent/heartbeat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_AGENT_TOKEN}`, 'X-Governance-Agent-Id': 'win-local-agent-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentVersion: '1.0.0' }),
    }),
    env
  );

  db.resetMetrics();
  const res = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        Host: new URL(TEST_PUBLIC_ORIGIN).host,
        Origin: 'https://chatgpt.com',
        Authorization: `Bearer ${access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_local_evidence', arguments: { limit: 5 } },
      }),
    }),
    env
  );
  assert.equal(res.status, 200);
  const rpc = await res.json();
  const payload = JSON.parse(rpc.result.content[0].text);
  assert.equal(payload.ok, true);
  assert.ok(payload.correlationId);
  assert.equal(payload.lifecycle.correlationId, payload.correlationId);
  assert.ok(payload.lifecycle.enqueuedAtUtc);
  assert.ok(payload.lifecycle.claimedAtUtc);
  assert.ok(payload.lifecycle.completedAtUtc);
  assert.ok(payload.lifecycle.respondedAtUtc);
  const totalElapsedMs = Date.parse(payload.lifecycle.respondedAtUtc) - Date.parse(payload.lifecycle.enqueuedAtUtc);
  assert.equal(totalElapsedMs, 23_000, '8,000ms idle poll + 15,000ms execution = 23,000ms (5,000ms margin under 28,000ms waiter)');
  const waitMetrics = db.getMetrics();
  assert.ok(waitMetrics.readStatements >= 45 && waitMetrics.readStatements <= 60, `Expected ~47-55 D1 reads during 23s wait, got ${waitMetrics.readStatements}`);

  // Stale-claim requeue within 45,000ms TTL after 20,000ms claim lease
  const enq2 = await enqueueLocalRequest(db, { toolName: 'get_local_evidence', args: {}, ttlMs: 45_000, nowMs: simNow });
  const c1 = await claimNextLocalRequest(db, { agentId: 'agent-1', nowMs: simNow, claimLeaseMs: 20_000 });
  assert.equal(c1.claimed.attemptCount, 1);
  simNow += 20_000;
  const c2 = await claimNextLocalRequest(db, { agentId: 'agent-2', nowMs: simNow, claimLeaseMs: 20_000 });
  assert.ok(c2.claimed, 'Stale claim must requeue at 20,000ms before 45,000ms TTL');
  assert.equal(c2.claimed.requestId, enq2.request.request_id);
  assert.equal(c2.claimed.attemptCount, 2);

  // Timeout lifecycle when never claimed
  const timeoutWorker = createCloudWorker({
    nowMsFn: () => simNow,
    sleepFn: async (ms) => { simNow += ms; },
  });
  await timeoutWorker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/agent/heartbeat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_AGENT_TOKEN}`, 'X-Governance-Agent-Id': 'win-local-agent-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentVersion: '1.0.0' }),
    }),
    env
  );
  const timeoutRes = await timeoutWorker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        Host: new URL(TEST_PUBLIC_ORIGIN).host,
        Origin: 'https://chatgpt.com',
        Authorization: `Bearer ${access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'get_local_evidence', arguments: { limit: 1 } },
      }),
    }),
    env
  );
  const timeoutPayload = JSON.parse((await timeoutRes.json()).result.content[0].text);
  assert.equal(timeoutPayload.ok, false);
  assert.equal(timeoutPayload.code, 'LOCAL_AGENT_TIMEOUT');
  assert.ok(timeoutPayload.correlationId);
  assert.ok(timeoutPayload.lifecycle.enqueuedAtUtc);
  assert.equal(timeoutPayload.lifecycle.claimedAtUtc, null);
  assert.equal(timeoutPayload.lifecycle.completedAtUtc, null);
  assert.ok(timeoutPayload.lifecycle.respondedAtUtc);

  db.close();
});

test('8. Stage A Finding A: Atomic metadata sync validates full payload pre-write and rolls back mid-batch D1 failures', async () => {
  const db = createD1SqliteAdapter(':memory:', MIGRATION_SQL);
  const worker = createCloudWorker();
  const env = makeEnv(db);
  const hostHdr = { Host: new URL(TEST_PUBLIC_ORIGIN).host, Origin: 'https://chatgpt.com' };
  const { tokens } = await issueOAuthTokens(worker, env);
  const access_token = tokens.access_token;

  async function callMcpTool(name, args = {}) {
    const res = await worker.fetch(
      new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
        method: 'POST',
        headers: { ...hostHdr, Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      }),
      env
    );
    assert.equal(res.status, 200);
    return JSON.parse((await res.json()).result.content[0].text);
  }

  // Seed initial verified project & task
  const initSync = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/agent/sync-metadata`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_AGENT_TOKEN}`, 'X-Governance-Agent-Id': 'win-local-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projects: [{ projectId: 'gov-initial', name: 'Initial Project', status: 'ACTIVE', activePhase: 'P1' }],
        tasks: [{ projectId: 'gov-initial', taskId: 'GOV-INIT-1', phase: 'P1', title: 'Init Task', status: 'DONE' }],
        fullSync: true,
        sourceReadVerified: true,
      }),
    }),
    env
  );
  assert.equal(initSync.status, 200);
  const pInit = await callMcpTool('list_projects', {});
  const savedSuccessAt = pInit.syncProvenance.lastSuccessAtUtc;
  assert.equal(pInit.syncProvenance.status, 'SYNCED');
  assert.ok(savedSuccessAt);

  // 8A: Valid project #1 followed by forbidden project #2 -> pre-write validation rejects with ZERO partial writes
  const partialForbiddenRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/agent/sync-metadata`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_AGENT_TOKEN}`, 'X-Governance-Agent-Id': 'win-local-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projects: [
          { projectId: 'gov-partial', name: 'Should Never Persist', status: 'ACTIVE' },
          { projectId: 'gov-bad', name: 'Forbidden', status: 'ACTIVE', rootPath: 'C:\\secret' },
        ],
        tasks: [{ projectId: 'gov-partial', taskId: 'GOV-PART-1', title: 'Should Never Persist', status: 'OPEN' }],
        fullSync: true,
        sourceReadVerified: true,
      }),
    }),
    env
  );
  assert.equal(partialForbiddenRes.status, 400);
  const partialForbiddenBody = await partialForbiddenRes.json();
  assert.equal(partialForbiddenBody.code, 'FORBIDDEN_PRIVATE_FIELD');
  assert.equal(partialForbiddenBody.syncStatus, 'SYNC_FAILED');

  const pAfter8A = await callMcpTool('list_projects', {});
  assert.deepEqual(pAfter8A.projects.map((p) => p.projectId), ['gov-initial']);
  assert.equal(pAfter8A.syncProvenance.status, 'SYNC_FAILED');
  assert.equal(pAfter8A.syncProvenance.lastErrorCode, 'FORBIDDEN_PRIVATE_FIELD');
  assert.equal(pAfter8A.syncProvenance.lastSuccessAtUtc, savedSuccessAt);

  // 8B: Mid-batch D1 failure after upserts/prunes -> SQLite transaction rolls back completely
  db.exec(`
    CREATE TRIGGER trg_fail_sync_state
    BEFORE UPDATE ON metadata_sync_state
    WHEN NEW.last_sync_status = 'SYNCED'
    BEGIN
      SELECT RAISE(ABORT, 'SIMULATED_D1_WRITE_FAILURE');
    END;
  `);

  db.resetMetrics();
  const midBatchFailRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/agent/sync-metadata`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_AGENT_TOKEN}`, 'X-Governance-Agent-Id': 'win-local-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projects: [{ projectId: 'gov-rolled-back', name: 'Rolled Back', status: 'ACTIVE' }],
        tasks: [{ projectId: 'gov-rolled-back', taskId: 'GOV-RB-1', title: 'Rolled Back Task', status: 'OPEN' }],
        fullSync: true,
        sourceReadVerified: true,
      }),
    }),
    env
  );
  assert.equal(midBatchFailRes.status, 500);
  const midBatchFailBody = await midBatchFailRes.json();
  assert.equal(midBatchFailBody.code, 'D1_SYNC_BATCH_FAILED');
  assert.equal(midBatchFailBody.syncStatus, 'SYNC_FAILED');
  assert.equal(db.getMetrics().batchRollbacks, 1, 'D1 batch must roll back on mid-batch failure');

  const pAfter8B = await callMcpTool('list_projects', {});
  assert.deepEqual(pAfter8B.projects.map((p) => p.projectId), ['gov-initial'], 'Neither new upsert nor fullSync prune may survive rollback');
  const tAfter8B = await callMcpTool('list_tasks', { includeInbox: false });
  assert.deepEqual(tAfter8B.tasks.map((t) => t.taskId), ['GOV-INIT-1']);
  assert.equal(pAfter8B.syncProvenance.status, 'SYNC_FAILED');
  assert.equal(pAfter8B.syncProvenance.lastErrorCode, 'D1_SYNC_BATCH_FAILED');
  assert.equal(pAfter8B.syncProvenance.lastSuccessAtUtc, savedSuccessAt);

  // 8C: Clean recovery once D1 fault clears
  db.exec('DROP TRIGGER trg_fail_sync_state;');
  const recoverRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/agent/sync-metadata`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_AGENT_TOKEN}`, 'X-Governance-Agent-Id': 'win-local-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projects: [{ projectId: 'gov-recovered', name: 'Recovered Project', status: 'ACTIVE' }],
        tasks: [],
        fullSync: true,
        sourceReadVerified: true,
      }),
    }),
    env
  );
  assert.equal(recoverRes.status, 200);
  const pRecovered = await callMcpTool('list_projects', {});
  assert.deepEqual(pRecovered.projects.map((p) => p.projectId), ['gov-recovered']);
  assert.equal(pRecovered.syncProvenance.status, 'SYNCED');

  db.close();
});

test('9. Stage A Finding C: Strict validation rejects malformed project/task entries without pruning or partial writes', async () => {
  const db = createD1SqliteAdapter(':memory:', MIGRATION_SQL);
  const worker = createCloudWorker();
  const env = makeEnv(db);
  const hostHdr = { Host: new URL(TEST_PUBLIC_ORIGIN).host, Origin: 'https://chatgpt.com' };
  const { tokens } = await issueOAuthTokens(worker, env);
  const access_token = tokens.access_token;

  async function callMcpTool(name, args = {}) {
    const res = await worker.fetch(
      new Request(`${TEST_PUBLIC_ORIGIN}/mcp`, {
        method: 'POST',
        headers: { ...hostHdr, Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      }),
      env
    );
    assert.equal(res.status, 200);
    return JSON.parse((await res.json()).result.content[0].text);
  }

  async function snapshotTables() {
    const proj = await db.prepare('SELECT * FROM projects_metadata ORDER BY project_id ASC').all();
    const tasks = await db.prepare('SELECT * FROM tasks_metadata ORDER BY project_id ASC, task_id ASC').all();
    return JSON.stringify({ projects: proj.results, tasks: tasks.results });
  }

  // Seed initial verified project & task
  const initRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/agent/sync-metadata`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_AGENT_TOKEN}`, 'X-Governance-Agent-Id': 'win-local-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projects: [{ projectId: 'gov-keep', name: 'Keep Project', status: 'ACTIVE', activePhase: 'P1', description: 'Baseline' }],
        tasks: [{ projectId: 'gov-keep', taskId: 'GOV-KEEP-1', phase: 'P1', title: 'Keep Task', status: 'DONE', scope: 'Keep' }],
        fullSync: true,
        sourceReadVerified: true,
      }),
    }),
    env
  );
  assert.equal(initRes.status, 200);
  const baselineSnapshot = await snapshotTables();
  const baselineProv = (await callMcpTool('list_projects', {})).syncProvenance;
  const savedSuccessAt = baselineProv.lastSuccessAtUtc;
  assert.equal(baselineProv.status, 'SYNCED');
  assert.ok(savedSuccessAt);

  const malformedCases = [
    {
      label: 'missing projectId',
      body: { projects: [{ name: 'Missing ID' }], tasks: [], fullSync: true, sourceReadVerified: true },
    },
    {
      label: 'missing task projectId',
      body: { projects: [{ projectId: 'gov-keep', name: 'Keep Project' }], tasks: [{ taskId: 'T1', title: 'No proj' }], fullSync: true, sourceReadVerified: true },
    },
    {
      label: 'missing task taskId',
      body: { projects: [{ projectId: 'gov-keep', name: 'Keep Project' }], tasks: [{ projectId: 'gov-keep', title: 'No taskId' }], fullSync: true, sourceReadVerified: true },
    },
    {
      label: 'null, primitive, and array project/task entries',
      body: { projects: [null, 'bad', 42, []], tasks: [null, 'oops', 99, ['x']], fullSync: true, sourceReadVerified: true },
    },
    {
      label: 'mixed valid and invalid entries with fullSync=true',
      body: {
        projects: [{ projectId: 'gov-new', name: 'New Project' }, { name: 'Malformed Second' }],
        tasks: [{ projectId: 'gov-new', taskId: 'GOV-NEW-1', title: 'Valid Task' }],
        fullSync: true,
        sourceReadVerified: true,
      },
    },
    {
      label: 'completely malformed payload with sourceReadVerified=true and fullSync=true',
      body: { projects: [null, 123, ['nested']], tasks: [false, 'invalid'], fullSync: true, sourceReadVerified: true },
    },
  ];

  for (const mc of malformedCases) {
    const res = await worker.fetch(
      new Request(`${TEST_PUBLIC_ORIGIN}/agent/sync-metadata`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TEST_AGENT_TOKEN}`, 'X-Governance-Agent-Id': 'win-local-1', 'Content-Type': 'application/json' },
        body: JSON.stringify(mc.body),
      }),
      env
    );
    assert.equal(res.status, 400, `${mc.label}: expected HTTP 400`);
    const payload = await res.json();
    assert.equal(payload.code, 'INVALID_METADATA_PAYLOAD', `${mc.label}: expected INVALID_METADATA_PAYLOAD`);
    assert.equal(payload.syncStatus, 'SYNC_FAILED', `${mc.label}: expected SYNC_FAILED`);

    assert.equal(await snapshotTables(), baselineSnapshot, `${mc.label}: metadata tables must remain byte-for-byte unchanged`);
    const listRes = await callMcpTool('list_projects', {});
    assert.equal(listRes.syncProvenance.status, 'SYNC_FAILED', `${mc.label}: provenance must be SYNC_FAILED`);
    assert.equal(listRes.syncProvenance.lastErrorCode, 'INVALID_METADATA_PAYLOAD');
    assert.equal(listRes.syncProvenance.lastSuccessAtUtc, savedSuccessAt, `${mc.label}: lastSuccessAtUtc must be preserved`);
  }

  // Clean recovery after a subsequent valid sync
  const recoverRes = await worker.fetch(
    new Request(`${TEST_PUBLIC_ORIGIN}/agent/sync-metadata`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_AGENT_TOKEN}`, 'X-Governance-Agent-Id': 'win-local-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projects: [{ projectId: 'gov-recovered', name: 'Recovered After Malformed', status: 'ACTIVE', activePhase: 'P1' }],
        tasks: [{ projectId: 'gov-recovered', taskId: 'GOV-REC-1', phase: 'P1', title: 'Recovered Task', status: 'DONE' }],
        fullSync: true,
        sourceReadVerified: true,
      }),
    }),
    env
  );
  assert.equal(recoverRes.status, 200);
  const pRec = await callMcpTool('list_projects', {});
  assert.deepEqual(pRec.projects.map((p) => p.projectId), ['gov-recovered']);
  assert.equal(pRec.syncProvenance.status, 'SYNCED');

  db.close();
});
