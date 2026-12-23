'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { createWorkspaceTracker } = require('../../test-helpers/controlled-workspace');
const { createGovernanceCore } = require('../../core/src');
const { createDesktopBridgeDispatcher } = require('../../desktop/bridge/core-desktop-bridge');
const {
  createMcpGateway,
  createMcpHttpServer,
  createOAuthStore,
  computeS256Challenge,
  writeMcpHealth,
  createHttpsTunnelSupervisor,
  STREAMABLE_HTTP_PROTOCOL_VERSIONS,
} = require('../src');

const workspace = createWorkspaceTracker();
test.afterEach(() => workspace.cleanupAll());

function createMockSecurityOps() {
  return {
    dpapiOps: {
      protect: (plain) => Buffer.from(plain, 'utf8').toString('base64'),
      unprotect: (cipher) => Buffer.from(cipher, 'base64').toString('utf8'),
    },
    aclOps: {
      getPrincipal: () => ({ account: 'TEST\\Owner', sid: 'S-1-5-21-1000-2000-3000-1001' }),
      applyAndVerify: () => ({ ok: true }),
      verify: () => ({ ok: true }),
    },
  };
}

function makeCore(t, extra = {}) {
  const dir = workspace.makeTmpDir('mcp-http-', t);
  const projDir = path.join(dir, 'proj');
  fs.mkdirSync(path.join(projDir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(projDir, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(projDir, 'docs', 'README.md'), '# Project Docs\n', 'utf8');
  fs.writeFileSync(path.join(projDir, '.env'), 'SECRET=should_not_read\n', 'utf8');

  const dataDir = path.join(dir, 'v2-data');
  const core = createGovernanceCore({
    dataDir,
    getCurrentPrincipalFn: () => ({ account: 'TEST\\Owner', sid: 'S-1-5-21-1000-2000-3000-1001' }),
    applyAclFn: () => ({ ok: true }),
    verifyAclFn: () => ({ ok: true }),
    ...extra,
  });
  core.owner.enrollOwnerSid({ confirm: true, expectedSid: 'S-1-5-21-1000-2000-3000-1001' });
  core.registry.registerProject({
    projectId: 'gov-test',
    name: 'Governance Test',
    canonicalRootPath: projDir,
    docsRoot: 'docs',
    reportsRoot: 'reports',
    allowedReadRoots: ['docs', 'reports'],
  });
  return { dir, projDir, dataDir, core };
}

function httpRequest(urlStr, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function issueBearerViaHttp(baseUrl, { scope = 'mcp:read mcp:inbox:write' } = {}) {
  const reg = await httpRequest(`${baseUrl}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'ChatGPT Test Client',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      scope,
    }),
  });
  assert.equal(reg.status, 201);
  const clientId = reg.json.client_id;
  const redirectUri = 'https://chatgpt.com/connector_platform_oauth_redirect';

  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = computeS256Challenge(verifier);
  const authUrl = `${baseUrl}/oauth/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&scope=${encodeURIComponent(scope)}&state=xyz`;

  const authPage = await httpRequest(authUrl);
  assert.equal(authPage.status, 200);
  const csrfMatch = authPage.text.match(/name="csrf" value="([a-f0-9]+)"/);
  assert.ok(csrfMatch, 'CSRF token must be rendered on Owner approval page');
  const setCookie = Array.isArray(authPage.headers['set-cookie'])
    ? authPage.headers['set-cookie'].join('; ')
    : String(authPage.headers['set-cookie'] || '');
  const sidMatch = setCookie.match(/gov_oauth_sid=([a-f0-9]+)/);
  assert.ok(sidMatch, 'gov_oauth_sid cookie must be set on GET /oauth/authorize');

  const approve = await httpRequest(`${baseUrl}/oauth/authorize`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: `gov_oauth_sid=${sidMatch[1]}`,
    },
    body: `csrf=${csrfMatch[1]}&decision=approve`,
  });
  assert.equal(approve.status, 302);
  const loc = new URL(approve.headers.location);
  const code = loc.searchParams.get('code');
  assert.ok(code);

  const tok = await httpRequest(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  });
  assert.equal(tok.status, 200);
  return { clientId, redirectUri, tokens: tok.json };
}

test('REQ-P1-001: Rejects non-loopback bind and enforces Streamable HTTP 2025-03-26/2025-06-18 (rejects 2024-11-05)', async (t) => {
  const { core } = makeCore(t);
  assert.throws(
    () => createMcpHttpServer(core, { host: '0.0.0.0', oauthOptions: createMockSecurityOps() }),
    /NON_LOOPBACK_BIND_FORBIDDEN/
  );

  const srv = createMcpHttpServer(core, { host: '127.0.0.1', port: 0, oauthOptions: createMockSecurityOps() });
  const info = await srv.start();
  t.after(() => srv.stop());

  assert.deepEqual(STREAMABLE_HTTP_PROTOCOL_VERSIONS, ['2025-03-26', '2025-06-18', '2025-11-25']);
  const baseUrl = `http://127.0.0.1:${info.port}`;
  const { tokens } = await issueBearerViaHttp(baseUrl);
  const authHeader = { Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'application/json' };

  // 2025-03-26, 2025-06-18, and 2025-11-25 accepted with Mcp-Session-Id
  for (const ver of ['2025-03-26', '2025-06-18', '2025-11-25']) {
    const initResp = await httpRequest(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ jsonrpc: '2.0', id: ver, method: 'initialize', params: { protocolVersion: ver } }),
    });
    assert.equal(initResp.status, 200);
    assert.equal(initResp.json.result.protocolVersion, ver);
    assert.ok(initResp.headers['mcp-session-id']);
  }

  // Legacy 2024-11-05 rejected fail-closed on /mcp initialize & header
  const init2024 = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: authHeader,
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2024-11-05' } }),
  });
  assert.equal(init2024.status, 400);
  assert.equal(init2024.json.error.code, -32602);

  const hdr2024 = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { ...authHeader, 'MCP-Protocol-Version': '2024-11-05' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
  });
  assert.equal(hdr2024.status, 400);
  assert.equal(hdr2024.json.error.code, -32602);
});

test('REQ-P1-002: OAuth 2.1 + PKCE S256, replay/rotation/revocation, and DPAPI/ACL fail-closed', async (t) => {
  const { core, dataDir } = makeCore(t);
  let nowMs = 1_700_000_000_000;
  const secOps = createMockSecurityOps();
  const oauthStore = createOAuthStore(dataDir, { ...secOps, nowMsFn: () => nowMs });
  const srv = createMcpHttpServer(core, { host: '127.0.0.1', port: 0, oauthStore });
  const info = await srv.start();
  t.after(() => srv.stop());

  const baseUrl = `http://127.0.0.1:${info.port}`;
  const discovery = await httpRequest(`${baseUrl}/.well-known/oauth-authorization-server`);
  assert.equal(discovery.status, 200);
  assert.deepEqual(discovery.json.code_challenge_methods_supported, ['S256']);

  // Reject plain PKCE
  const client = oauthStore.registerClient({
    client_name: 'PKCE Test',
    redirect_uris: ['https://chatgpt.com/cb'],
  });
  assert.throws(
    () => oauthStore.createAuthorizationCode({
      clientId: client.client_id,
      redirectUri: 'https://chatgpt.com/cb',
      codeChallenge: 'plain_challenge',
      codeChallengeMethod: 'plain',
      scope: 'mcp:read',
      ownerConfirmed: true,
    }),
    /PKCE S256/
  );
  assert.throws(
    () => oauthStore.createAuthorizationCode({
      clientId: client.client_id,
      redirectUri: 'https://chatgpt.com/cb',
      codeChallenge: computeS256Challenge('v1234567890123456789012345678901234567890123'),
      codeChallengeMethod: 'S256',
      scope: 'mcp:read',
      ownerConfirmed: false,
    }),
    /Owner confirmation/
  );

  const verifier = crypto.randomBytes(32).toString('base64url');
  const code = oauthStore.createAuthorizationCode({
    clientId: client.client_id,
    redirectUri: 'https://chatgpt.com/cb',
    codeChallenge: computeS256Challenge(verifier),
    codeChallengeMethod: 'S256',
    scope: 'mcp:read',
    ownerConfirmed: true,
  });

  const tok1 = oauthStore.exchangeAuthorizationCode({
    code,
    clientId: client.client_id,
    redirectUri: 'https://chatgpt.com/cb',
    codeVerifier: verifier,
  });
  assert.ok(tok1.access_token);

  // Code replay fails closed
  assert.throws(
    () => oauthStore.exchangeAuthorizationCode({
      code,
      clientId: client.client_id,
      redirectUri: 'https://chatgpt.com/cb',
      codeVerifier: verifier,
    }),
    /already been used/
  );

  // Refresh rotation & reuse detection
  const tok2 = oauthStore.exchangeRefreshToken({ refreshToken: tok1.refresh_token, clientId: client.client_id });
  assert.notEqual(tok2.refresh_token, tok1.refresh_token);
  assert.throws(
    () => oauthStore.exchangeRefreshToken({ refreshToken: tok1.refresh_token, clientId: client.client_id }),
    /rotated or revoked/
  );
  // Entire family revoked
  assert.throws(
    () => oauthStore.exchangeRefreshToken({ refreshToken: tok2.refresh_token, clientId: client.client_id }),
    /rotated or revoked/
  );

  // Revoke access token immediately blocks /mcp
  const { tokens: liveTokens } = await issueBearerViaHttp(baseUrl);
  await httpRequest(`${baseUrl}/oauth/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: liveTokens.access_token }),
  });
  const afterRevoke = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${liveTokens.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(afterRevoke.status, 401);

  // Access token expiry (15m TTL) -> 401 TOKEN_EXPIRED
  const { tokens: expTokens } = await issueBearerViaHttp(baseUrl);
  nowMs += 16 * 60 * 1000;
  const afterExp = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${expTokens.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  assert.equal(afterExp.status, 401);
  assert.equal(afterExp.json.code, 'TOKEN_EXPIRED');

  // Hostile Host on OAuth endpoints fails closed (403 FORBIDDEN_HOST)
  const badOAuthHost = await httpRequest(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { Host: `evil.example:${info.port}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: 'x', client_id: 'y' }),
  });
  assert.equal(badOAuthHost.status, 403);
  assert.equal(badOAuthHost.json.code, 'FORBIDDEN_HOST');

  // ACL failure fails closed
  const badDir = workspace.makeTmpDir('acl-fail-', t);
  const badStore = createOAuthStore(badDir, {
    dpapiOps: secOps.dpapiOps,
    aclOps: {
      getPrincipal: () => ({ account: 'TEST\\Owner', sid: 'S-1-5-21-1000-2000-3000-1001' }),
      applyAndVerify: () => ({ ok: false, reason: 'Simulated ACL failure' }),
      verify: () => ({ ok: false, reason: 'Simulated ACL failure' }),
    },
  });
  assert.throws(() => badStore.registerClient({ redirect_uris: ['https://chatgpt.com/cb'] }), /AUTH_STORAGE_ERROR|Simulated ACL/);
});

test('REQ-P1-002 (Win32 DPAPI + NTFS ACL): real Windows DPAPI encryption & ACL enforcement', async (t) => {
  if (process.platform !== 'win32') return;
  const dir = workspace.makeTmpDir('win-dpapi-', t);
  const store = createOAuthStore(dir);
  const client = store.registerClient({ client_name: 'WinDPAPI', redirect_uris: ['https://chatgpt.com/cb'] });
  assert.ok(client.client_id);
  const raw = fs.readFileSync(store.statePath, 'utf8');
  assert.equal(raw.includes('WinDPAPI'), false, 'Plaintext client name must not appear in DPAPI file');
  const loaded = store.getClient(client.client_id);
  assert.equal(loaded.client_name, 'WinDPAPI');
});

test('REQ-P1-002 (Origin & DNS Rebinding): all 5 Origin/Host positive and negative cases', async (t) => {
  const { core } = makeCore(t);
  const srv = createMcpHttpServer(core, { host: '127.0.0.1', port: 0, oauthOptions: createMockSecurityOps() });
  const info = await srv.start();
  t.after(() => srv.stop());

  const baseUrl = `http://127.0.0.1:${info.port}`;
  const { tokens } = await issueBearerViaHttp(baseUrl);
  const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

  // 1. Trusted Origin
  const trusted = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens.access_token}`, Origin: 'https://chatgpt.com', 'Content-Type': 'application/json' },
    body: payload,
  });
  assert.equal(trusted.status, 200);

  // 2. Untrusted Origin
  const untrusted = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens.access_token}`, Origin: 'https://evil.example', 'Content-Type': 'application/json' },
    body: payload,
  });
  assert.equal(untrusted.status, 403);
  assert.equal(untrusted.json.code, 'FORBIDDEN_ORIGIN');

  // 3. Malformed / null Origin
  for (const badOrigin of ['null', 'not-a-url', '*', 'javascript:alert(1)']) {
    const mal = await httpRequest(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens.access_token}`, Origin: badOrigin, 'Content-Type': 'application/json' },
      body: payload,
    });
    assert.equal(mal.status, 403);
    assert.equal(mal.json.code, 'FORBIDDEN_ORIGIN');
  }

  // 4a. Missing Origin + authenticated non-browser client -> allowed
  const missingNonBrowser = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'application/json' },
    body: payload,
  });
  assert.equal(missingNonBrowser.status, 200);

  // 4b. Missing Origin + unauthenticated -> 401
  const missingUnauth = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
  });
  assert.equal(missingUnauth.status, 401);

  // 4c. Missing Origin + browser-indicative Sec-Fetch-Site -> 403 FORBIDDEN_ORIGIN
  const missingBrowser = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens.access_token}`, 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
    body: payload,
  });
  assert.equal(missingBrowser.status, 403);
  assert.equal(missingBrowser.json.code, 'FORBIDDEN_ORIGIN');

  // 5. DNS-rebinding-style hostile Host header
  const rebindHost = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      Host: `attacker-rebind.example:${info.port}`,
      Origin: 'https://chatgpt.com',
      'Content-Type': 'application/json',
    },
    body: payload,
  });
  assert.equal(rebindHost.status, 403);
  assert.equal(rebindHost.json.code, 'FORBIDDEN_HOST');
});

test('REQ-P1-003 & REQ-P1-004: Scope separation, path jail, ADR-011 server fields, 409 conflict & timeout', async (t) => {
  const { core } = makeCore(t);
  const srv = createMcpHttpServer(core, {
    host: '127.0.0.1',
    port: 0,
    toolTimeoutMs: 50,
    oauthOptions: createMockSecurityOps(),
    _testToolOverrides: {
      list_reports: () => new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 300)),
    },
  });
  const info = await srv.start();
  t.after(() => srv.stop());

  const baseUrl = `http://127.0.0.1:${info.port}`;
  const { tokens: readOnlyTokens } = await issueBearerViaHttp(baseUrl, { scope: 'mcp:read' });
  const { tokens: rwTokens } = await issueBearerViaHttp(baseUrl, { scope: 'mcp:read mcp:inbox:write' });

  const validSubmission = {
    taskId: 'GOV-HTTP-1',
    projectId: 'gov-test',
    phase: 'Phase 1',
    title: 'Verify HTTP MCP submission',
    scope: 'Test submit_task_inbox over Streamable HTTP.',
    nonGoals: ['No Phase 2 work'],
    dependencies: [],
    deliverables: ['Inbox record'],
    acceptanceCriteria: ['Record stays INBOX_PENDING_OWNER_APPROVAL'],
  };

  // Read-only token cannot call submit_task_inbox
  const deniedWrite = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${readOnlyTokens.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'submit_task_inbox', arguments: validSubmission } }),
  });
  assert.equal(deniedWrite.status, 403);
  assert.match(deniedWrite.json.error.message, /INSUFFICIENT_SCOPE/);

  // Path jail blocks .env
  const readEnv = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${readOnlyTokens.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'read_project_file', arguments: { projectId: 'gov-test', relativePath: '.env' } } }),
  });
  assert.equal(readEnv.status, 200);
  const envPayload = JSON.parse(readEnv.json.result.content[0].text);
  assert.equal(envPayload.ok, false);

  // ADR-011 server-owned field override rejected
  const spoofSubmit = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${rwTokens.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'submit_task_inbox', arguments: { ...validSubmission, submittedBy: 'spoofed-admin', status: 'APPROVED' } },
    }),
  });
  const spoofPayload = JSON.parse(spoofSubmit.json.result.content[0].text);
  assert.equal(spoofPayload.ok, false);
  assert.equal(spoofPayload.statusCode, 400);

  // Valid write submission sets server-owned fields and INBOX_PENDING_OWNER_APPROVAL
  const okSubmit = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${rwTokens.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'submit_task_inbox', arguments: validSubmission } }),
  });
  const okPayload = JSON.parse(okSubmit.json.result.content[0].text);
  assert.equal(okPayload.ok, true);
  assert.equal(okPayload.submission.status, 'INBOX_PENDING_OWNER_APPROVAL');
  assert.equal(okPayload.submission.submissionSource, 'chatgpt-web-oauth');
  assert.equal(okPayload.submission.submittedBy, 'owner-oauth-approved');

  // Conflicting payload for same (projectId, taskId) returns 409 DUPLICATE_TASK_ID_CONFLICT
  const conflictSubmit = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${rwTokens.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'submit_task_inbox', arguments: { ...validSubmission, title: 'Different conflicting title' } },
    }),
  });
  const conflictPayload = JSON.parse(conflictSubmit.json.result.content[0].text);
  assert.equal(conflictPayload.ok, false);
  assert.equal(conflictPayload.code, 'DUPLICATE_TASK_ID_CONFLICT');

  // Bounded TOOL_TIMEOUT over HTTP /mcp
  const timeoutResp = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${readOnlyTokens.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 15, method: 'tools/call', params: { name: 'list_reports', arguments: { projectId: 'gov-test' } } }),
  });
  const timeoutPayload = JSON.parse(timeoutResp.json.result.content[0].text);
  assert.equal(timeoutPayload.ok, false);
  assert.equal(timeoutPayload.code, 'TOOL_TIMEOUT');
});

test('REQ-P1-005 & REQ-P1-001 Supervisor: mcp-health.json + desktop bridge integration & single-instance recovery', async (t) => {
  const { core, dataDir } = makeCore(t);
  const gateway = createMcpGateway(core);
  const dispatcher = createDesktopBridgeDispatcher(core, gateway);

  // Mock tunnel supervisor with single-instance tracking
  const spawnedChildren = [];
  const supervisor = createHttpsTunnelSupervisor({
    dataDir,
    maxRetries: 1,
    baseBackoffMs: 20,
    spawnFn: () => {
      const child = new EventEmitter();
      child.pid = 50000 + spawnedChildren.length;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {
        setImmediate(() => child.emit('exit', 0, 'SIGTERM'));
      };
      spawnedChildren.push(child);
      return child;
    },
  });

  await supervisor.start({ localPort: 45123, provider: 'cloudflared' });
  spawnedChildren[0].stderr.emit('data', Buffer.from('INF https://sample-gov-test.trycloudflare.com\n'));

  let summary = await dispatcher.dispatch('dashboard.summary', {});
  assert.equal(summary.mcpStatus.tunnelState, 'CONNECTED');
  assert.equal(summary.mcpStatus.connectionHealth, 'HEALTHY');
  assert.equal(summary.systemHealth, 'UNKNOWN', 'Unverified chatGptWebVerified must keep systemHealth UNKNOWN');

  // Unexpected exit marks TUNNEL_DISCONNECTED -> DEGRADED and retries once
  spawnedChildren[0].emit('exit', 1, null);
  summary = await dispatcher.dispatch('dashboard.summary', {});
  assert.equal(summary.mcpStatus.tunnelState, 'TUNNEL_DISCONNECTED');
  assert.equal(summary.systemHealth, 'DEGRADED');

  await new Promise((r) => setTimeout(r, 60));
  assert.equal(spawnedChildren.length, 2, 'Bounded backoff retry should spawn replacement');

  // Marked chatGptWebVerified=true -> systemHealth HEALTHY
  writeMcpHealth(dataDir, { tunnelState: 'CONNECTED', connectionHealth: 'HEALTHY', chatGptWebVerified: true });
  summary = await dispatcher.dispatch('dashboard.summary', {});
  assert.equal(summary.systemHealth, 'HEALTHY');

  await supervisor.stop();
});

test('REQ-P1-002 (OAuth Top-Level Navigation & Strict Origin Regression): all 8 navigation/Origin/Host/PKCE cases', async (t) => {
  const { core } = makeCore(t);
  const srv = createMcpHttpServer(core, {
    host: '127.0.0.1',
    port: 0,
    publicOrigin: 'https://tunnel-regression.trycloudflare.com',
    oauthOptions: createMockSecurityOps(),
  });
  const info = await srv.start();
  t.after(() => srv.stop());

  const baseUrl = `http://127.0.0.1:${info.port}`;
  const reg = await httpRequest(`${baseUrl}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Nav Regression Client',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      scope: 'mcp:read mcp:inbox:write',
    }),
  });
  assert.equal(reg.status, 201);
  const clientId = reg.json.client_id;
  const redirectUri = 'https://chatgpt.com/connector_platform_oauth_redirect';
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = computeS256Challenge(verifier);
  const oauthState = 'state-nav-check-123';
  const authPath = `/oauth/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&scope=${encodeURIComponent('mcp:read mcp:inbox:write')}&state=${encodeURIComponent(oauthState)}`;

  // 1. Legitimate OAuth top-level GET navigation without Origin (with Sec-Fetch-* browser headers)
  const navGet = await httpRequest(`${baseUrl}${authPath}`, {
    method: 'GET',
    headers: {
      Host: 'tunnel-regression.trycloudflare.com',
      'Sec-Fetch-Site': 'cross-site',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Dest': 'document',
    },
  });
  assert.equal(navGet.status, 200);
  const csrfMatch = navGet.text.match(/name="csrf" value="([a-f0-9]+)"/);
  assert.ok(csrfMatch);

  // 2. OAuth GET with untrusted Host -> 403 FORBIDDEN_HOST
  const badHostGet = await httpRequest(`${baseUrl}${authPath}`, {
    method: 'GET',
    headers: {
      Host: 'attacker.example',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Dest': 'document',
    },
  });
  assert.equal(badHostGet.status, 403);
  assert.equal(badHostGet.json.code, 'FORBIDDEN_HOST');

  // 3a. OAuth GET with explicitly untrusted Origin -> 403 FORBIDDEN_ORIGIN
  const badOriginGet = await httpRequest(`${baseUrl}${authPath}`, {
    method: 'GET',
    headers: {
      Host: 'tunnel-regression.trycloudflare.com',
      Origin: 'https://evil.example',
    },
  });
  assert.equal(badOriginGet.status, 403);
  assert.equal(badOriginGet.json.code, 'FORBIDDEN_ORIGIN');

  // 3b. OAuth GET with non-navigation browser fetch (Sec-Fetch-Mode: cors) and missing Origin -> 403 FORBIDDEN_ORIGIN
  const corsGet = await httpRequest(`${baseUrl}${authPath}`, {
    method: 'GET',
    headers: {
      Host: 'tunnel-regression.trycloudflare.com',
      'Sec-Fetch-Site': 'cross-site',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Dest': 'empty',
    },
  });
  assert.equal(corsGet.status, 403);
  assert.equal(corsGet.json.code, 'FORBIDDEN_ORIGIN');

  // 7. Complete OAuth consent, verify state echo & PKCE S256
  const approve = await httpRequest(`${baseUrl}/oauth/authorize`, {
    method: 'POST',
    headers: {
      Host: 'tunnel-regression.trycloudflare.com',
      Origin: 'https://tunnel-regression.trycloudflare.com',
      Cookie: `gov_oauth_sid=${csrfMatch[1]}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `csrf=${csrfMatch[1]}&decision=approve`,
  });
  assert.equal(approve.status, 302);
  const loc = new URL(approve.headers.location);
  assert.equal(loc.searchParams.get('state'), oauthState);
  const code = loc.searchParams.get('code');
  assert.ok(code);

  // 6a. Token POST with browser-indicative header & missing Origin -> 403 FORBIDDEN_ORIGIN
  const tokenBrowserMissingOrigin = await httpRequest(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: {
      Host: 'tunnel-regression.trycloudflare.com',
      'Sec-Fetch-Site': 'cross-site',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `grant_type=authorization_code&code=${encodeURIComponent(code)}&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_verifier=${encodeURIComponent(verifier)}`,
  });
  assert.equal(tokenBrowserMissingOrigin.status, 403);
  assert.equal(tokenBrowserMissingOrigin.json.code, 'FORBIDDEN_ORIGIN');

  // 6b. Token POST with untrusted Origin -> 403 FORBIDDEN_ORIGIN
  const tokenUntrustedOrigin = await httpRequest(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: {
      Host: 'tunnel-regression.trycloudflare.com',
      Origin: 'https://evil.example',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `grant_type=authorization_code&code=${encodeURIComponent(code)}&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_verifier=${encodeURIComponent(verifier)}`,
  });
  assert.equal(tokenUntrustedOrigin.status, 403);
  assert.equal(tokenUntrustedOrigin.json.code, 'FORBIDDEN_ORIGIN');

  // 6c. Token POST from non-browser server-to-server client (no Origin, no Sec-Fetch-*) -> 200
  const tokenOk = await httpRequest(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: {
      Host: 'tunnel-regression.trycloudflare.com',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `grant_type=authorization_code&code=${encodeURIComponent(code)}&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_verifier=${encodeURIComponent(verifier)}`,
  });
  assert.equal(tokenOk.status, 200);
  const accessToken = tokenOk.json.access_token;

  // 4. MCP POST without Origin (browser-indicative rejected 403; unauthenticated rejected 401; authenticated non-browser 200)
  const mcpBrowserMissingOrigin = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Sec-Fetch-Site': 'cross-site',
      'Sec-Fetch-Mode': 'navigate',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(mcpBrowserMissingOrigin.status, 403);
  assert.equal(mcpBrowserMissingOrigin.json.code, 'FORBIDDEN_ORIGIN');

  const mcpUnauth = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  assert.equal(mcpUnauth.status, 401);

  // 5. MCP POST with untrusted Origin -> 403 FORBIDDEN_ORIGIN
  const mcpUntrustedOrigin = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Origin: 'https://evil.example',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
  });
  assert.equal(mcpUntrustedOrigin.status, 403);
  assert.equal(mcpUntrustedOrigin.json.code, 'FORBIDDEN_ORIGIN');

  // 8. DNS-rebinding Host mismatch on /mcp -> 403 FORBIDDEN_HOST
  const mcpRebindHost = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Host: 'rebind.attacker.example',
      Origin: 'https://chatgpt.com',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
  });
  assert.equal(mcpRebindHost.status, 403);
  assert.equal(mcpRebindHost.json.code, 'FORBIDDEN_HOST');
});

test('REQ-P1-002 (OAuth Authorization Session Integrity & CSP Redirect Regression): all 8 session cases', async (t) => {
  const { core, dataDir } = makeCore(t);
  let nowMs = 1_700_000_000_000;
  const secOps = createMockSecurityOps();
  const makeSrv = () => createMcpHttpServer(core, {
    host: '127.0.0.1',
    port: 0,
    publicOrigin: 'https://session-regression.trycloudflare.com',
    oauthStore: createOAuthStore(dataDir, { ...secOps, nowMsFn: () => nowMs }),
  });

  const srv1 = makeSrv();
  const info1 = await srv1.start();
  t.after(() => srv1.stop());
  const base1 = `http://127.0.0.1:${info1.port}`;

  const reg = await httpRequest(`${base1}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'ChatGPT',
      redirect_uris: ['https://chatgpt.com/connector/oauth/sessionTest'],
      scope: 'mcp:read mcp:inbox:write',
    }),
  });
  assert.equal(reg.status, 201);
  const clientId = reg.json.client_id;
  const redirectUri = 'https://chatgpt.com/connector/oauth/sessionTest';
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = computeS256Challenge(verifier);
  const stateA = 'state-A';
  const stateB = 'state-B';
  const authUrl = (st) => `/oauth/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&scope=${encodeURIComponent('mcp:read mcp:inbox:write')}&state=${encodeURIComponent(st)}`;

  // 1. Valid authorization GET: check CSP form-action includes redirect origin & Set-Cookie attributes
  const getA = await httpRequest(`${base1}${authUrl(stateA)}`, {
    method: 'GET',
    headers: { Host: 'session-regression.trycloudflare.com', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' },
  });
  assert.equal(getA.status, 200);
  assert.match(getA.headers['content-security-policy'], /form-action 'self' https:\/\/chatgpt\.com/);
  const setCookie = String(getA.headers['set-cookie'] || '');
  assert.match(setCookie, /gov_oauth_sid=[a-f0-9]+/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Path=\/oauth\/authorize/);
  assert.match(setCookie, /Secure/);
  const csrfA = getA.text.match(/name="csrf" value="([a-f0-9]+)"/)[1];

  // Concurrent second authorization GET (must not overwrite session A)
  const getB = await httpRequest(`${base1}${authUrl(stateB)}`, {
    method: 'GET',
    headers: { Host: 'session-regression.trycloudflare.com', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' },
  });
  assert.equal(getB.status, 200);
  const csrfB = getB.text.match(/name="csrf" value="([a-f0-9]+)"/)[1];
  assert.notEqual(csrfA, csrfB);

  // 2. Missing session -> 400 invalid_request
  const missingSess = await httpRequest(`${base1}/oauth/authorize`, {
    method: 'POST',
    headers: { Host: 'session-regression.trycloudflare.com', Origin: 'https://session-regression.trycloudflare.com', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `csrf=nonexistent&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(stateA)}&decision=approve`,
  });
  assert.equal(missingSess.status, 400);
  assert.equal(missingSess.json.error, 'invalid_request');

  // 4. Mismatched state -> 400 invalid_request
  const badState = await httpRequest(`${base1}/oauth/authorize`, {
    method: 'POST',
    headers: { Host: 'session-regression.trycloudflare.com', Origin: 'https://session-regression.trycloudflare.com', Cookie: `gov_oauth_sid=${csrfA}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `csrf=${csrfA}&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=wrong-state&decision=approve`,
  });
  assert.equal(badState.status, 400);
  assert.equal(badState.json.error, 'invalid_request');

  // 5. Mismatched client_id -> 400 invalid_request
  const badClient = await httpRequest(`${base1}/oauth/authorize`, {
    method: 'POST',
    headers: { Host: 'session-regression.trycloudflare.com', Origin: 'https://session-regression.trycloudflare.com', Cookie: `gov_oauth_sid=${csrfA}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `csrf=${csrfA}&client_id=wrong_client&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(stateA)}&decision=approve`,
  });
  assert.equal(badClient.status, 400);
  assert.equal(badClient.json.error, 'invalid_request');

  // 6. Mismatched redirect_uri -> 400 invalid_request
  const badRedir = await httpRequest(`${base1}/oauth/authorize`, {
    method: 'POST',
    headers: { Host: 'session-regression.trycloudflare.com', Origin: 'https://session-regression.trycloudflare.com', Cookie: `gov_oauth_sid=${csrfA}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `csrf=${csrfA}&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent('https://evil.example/cb')}&state=${encodeURIComponent(stateA)}&decision=approve`,
  });
  assert.equal(badRedir.status, 400);
  assert.equal(badRedir.json.error, 'invalid_request');

  // 7. Session persists across server restart & concurrent session A still succeeds on srv2
  await srv1.stop();
  const srv2 = makeSrv();
  const info2 = await srv2.start();
  t.after(() => srv2.stop());
  const base2 = `http://127.0.0.1:${info2.port}`;

  const approveA = await httpRequest(`${base2}/oauth/authorize`, {
    method: 'POST',
    headers: {
      Host: 'session-regression.trycloudflare.com',
      Origin: 'https://session-regression.trycloudflare.com',
      Cookie: `gov_oauth_sid=${csrfA}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `csrf=${csrfA}&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(stateA)}&decision=approve`,
  });
  assert.equal(approveA.status, 302);
  const locA = new URL(approveA.headers.location);
  assert.equal(locA.searchParams.get('state'), stateA);
  const codeA = locA.searchParams.get('code');
  assert.ok(codeA);

  // 8. Authorization code single-use behavior
  const tokA = await httpRequest(`${base2}/oauth/token`, {
    method: 'POST',
    headers: { Host: 'session-regression.trycloudflare.com', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=authorization_code&code=${encodeURIComponent(codeA)}&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_verifier=${encodeURIComponent(verifier)}`,
  });
  assert.equal(tokA.status, 200);
  const replayA = await httpRequest(`${base2}/oauth/token`, {
    method: 'POST',
    headers: { Host: 'session-regression.trycloudflare.com', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=authorization_code&code=${encodeURIComponent(codeA)}&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_verifier=${encodeURIComponent(verifier)}`,
  });
  assert.equal(replayA.status, 400);
  assert.equal(replayA.json.error, 'invalid_grant');

  // 3. Expired session (> 5 min) -> 400 invalid_request
  nowMs += 6 * 60 * 1000;
  const expiredB = await httpRequest(`${base2}/oauth/authorize`, {
    method: 'POST',
    headers: {
      Host: 'session-regression.trycloudflare.com',
      Origin: 'https://session-regression.trycloudflare.com',
      Cookie: `gov_oauth_sid=${csrfB}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `csrf=${csrfB}&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(stateB)}&decision=approve`,
  });
  assert.equal(expiredB.status, 400);
  assert.equal(expiredB.json.error, 'invalid_request');
});

test('REQ-P1-001 & REQ-P1-002 (Streamable HTTP Session, Accept/SSE, Content-Type, Audience & Restart): full matrix', async (t) => {
  const { core, dataDir } = makeCore(t);
  let nowMs = 1_700_000_000_000;
  const secOps = createMockSecurityOps();
  const makeSrv = () => createMcpHttpServer(core, {
    host: '127.0.0.1',
    port: 0,
    nowMsFn: () => nowMs,
    oauthStore: createOAuthStore(dataDir, { ...secOps, nowMsFn: () => nowMs }),
  });

  const srv1 = makeSrv();
  const info1 = await srv1.start();
  t.after(() => srv1.stop());
  const base1 = `http://127.0.0.1:${info1.port}`;
  const { tokens } = await issueBearerViaHttp(base1);
  const auth = { Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'application/json' };

  // 1. Initialize mints Mcp-Session-Id (2025-11-25), initialized notification returns 202
  const init = await httpRequest(`${base1}/mcp`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }),
  });
  assert.equal(init.status, 200);
  assert.equal(init.json.result.protocolVersion, '2025-11-25');
  const sid = init.headers['mcp-session-id'];
  assert.ok(sid);

  const notif = await httpRequest(`${base1}/mcp`, {
    method: 'POST',
    headers: { ...auth, 'Mcp-Session-Id': sid },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });
  assert.equal(notif.status, 202);

  // 2. Reuse session for tools/list (JSON) & SSE Accept
  const listJson = await httpRequest(`${base1}/mcp`, {
    method: 'POST',
    headers: { ...auth, 'Mcp-Session-Id': sid, Accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  assert.equal(listJson.status, 200);
  assert.equal(listJson.json.result.tools.length, 9);

  const listSse = await httpRequest(`${base1}/mcp`, {
    method: 'POST',
    headers: { ...auth, 'Mcp-Session-Id': sid, Accept: 'text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
  });
  assert.equal(listSse.status, 200);
  assert.match(listSse.headers['content-type'], /text\/event-stream/);
  assert.match(listSse.text, /^event: message\ndata: /);

  // 3. Invalid Content-Type -> 415, invalid Accept -> 406, invalid Mcp-Session-Id -> 404
  const badCt = await httpRequest(`${base1}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'text/plain' },
    body: '{}',
  });
  assert.equal(badCt.status, 415);

  const badAccept = await httpRequest(`${base1}/mcp`, {
    method: 'POST',
    headers: { ...auth, Accept: 'image/png' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
  });
  assert.equal(badAccept.status, 406);

  const badSid = await httpRequest(`${base1}/mcp`, {
    method: 'POST',
    headers: { ...auth, 'Mcp-Session-Id': 'nonexistent-sid' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' }),
  });
  assert.equal(badSid.status, 404);

  // 4. DELETE /mcp terminates session -> subsequent reuse returns 404
  const del = await httpRequest(`${base1}/mcp`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${tokens.access_token}`, 'Mcp-Session-Id': sid },
  });
  assert.equal(del.status, 204);
  const afterDel = await httpRequest(`${base1}/mcp`, {
    method: 'POST',
    headers: { ...auth, 'Mcp-Session-Id': sid },
    body: JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/list' }),
  });
  assert.equal(afterDel.status, 404);

  // 5. Session expiration (> 30m) returns 404
  const init2 = await httpRequest(`${base1}/mcp`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'initialize', params: { protocolVersion: '2025-11-25' } }),
  });
  const sid2 = init2.headers['mcp-session-id'];
  nowMs += 31 * 60 * 1000;
  const { tokens: freshAfterExp } = await issueBearerViaHttp(base1);
  const expiredSess = await httpRequest(`${base1}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${freshAfterExp.access_token}`, 'Content-Type': 'application/json', 'Mcp-Session-Id': sid2 },
    body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/list' }),
  });
  assert.equal(expiredSess.status, 404);

  // 6. Tool discovery after server restart with existing token
  await srv1.stop();
  const srv2 = makeSrv();
  const info2 = await srv2.start();
  t.after(() => srv2.stop());
  const base2 = `http://127.0.0.1:${info2.port}`;
  nowMs = 1_700_000_000_000;
  const { tokens: tokens2 } = await issueBearerViaHttp(base2);
  const listAfterRestart = await httpRequest(`${base2}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens2.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }),
  });
  assert.equal(listAfterRestart.status, 200);
  assert.equal(listAfterRestart.json.result.tools.length, 9);
});

test('Test 10: read_project_file and get_project_context normalize content to fileText over HTTP', async (t) => {
  const { projDir, core } = makeCore(t);
  fs.mkdirSync(path.join(projDir, 'docs', 'planning'), { recursive: true });
  fs.writeFileSync(path.join(projDir, 'docs', 'README.md'), '# Docs Index\nHello Governance\n', 'utf8');
  fs.writeFileSync(path.join(projDir, 'docs', 'planning', 'PHASE-PLAN.md'), '# Phase Plan\nPhase 1 active\n', 'utf8');

  const srv = createMcpHttpServer(core, { port: 0, oauthOptions: createMockSecurityOps() });
  const info = await srv.start();
  t.after(() => srv.stop());

  const baseUrl = `http://127.0.0.1:${info.port}`;
  const { tokens } = await issueBearerViaHttp(baseUrl, { scope: 'mcp:read' });
  const headers = {
    Authorization: `Bearer ${tokens.access_token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };

  const readOk = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 101,
      method: 'tools/call',
      params: { name: 'read_project_file', arguments: { projectId: 'gov-test', relativePath: 'docs/README.md' } },
    }),
  });
  assert.equal(readOk.status, 200);
  assert.equal(readOk.json.result.isError, false);
  const parsedRead = JSON.parse(readOk.json.result.content[0].text);
  assert.equal(parsedRead.ok, true);
  assert.equal(typeof parsedRead.fileText, 'string');
  assert.match(parsedRead.fileText, /Hello Governance/);
  assert.equal(Object.prototype.hasOwnProperty.call(parsedRead, 'content'), false);

  const ctxOk = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 102,
      method: 'tools/call',
      params: { name: 'get_project_context', arguments: { projectId: 'gov-test' } },
    }),
  });
  assert.equal(ctxOk.status, 200);
  assert.equal(ctxOk.json.result.isError, false);
  const parsedCtx = JSON.parse(ctxOk.json.result.content[0].text);
  assert.equal(parsedCtx.ok, true);
  assert.equal(typeof parsedCtx.docsReadme.fileText, 'string');
  assert.match(parsedCtx.docsReadme.fileText, /Docs Index/);
  assert.equal(Object.prototype.hasOwnProperty.call(parsedCtx.docsReadme, 'content'), false);
  assert.equal(typeof parsedCtx.phasePlan.fileText, 'string');
  assert.match(parsedCtx.phasePlan.fileText, /Phase 1 active/);
  assert.equal(Object.prototype.hasOwnProperty.call(parsedCtx.phasePlan, 'content'), false);

  const readMissing = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 103,
      method: 'tools/call',
      params: { name: 'read_project_file', arguments: { projectId: 'gov-test', relativePath: 'docs/missing.md' } },
    }),
  });
  assert.equal(readMissing.status, 200);
  assert.equal(readMissing.json.result.isError, true);
  const parsedMissing = JSON.parse(readMissing.json.result.content[0].text);
  assert.equal(parsedMissing.ok, false);
  assert.equal(parsedMissing.code, 'FILE_NOT_FOUND');
});

test('Test 11: OAuth verifyAccessToken rejects missing or mismatched aud and preserves aud across code and refresh flows', async (t) => {
  const { dataDir, core } = makeCore(t);
  const storeDir = path.join(dataDir, 'aud-unit');
  fs.mkdirSync(storeDir, { recursive: true });
  const store = createOAuthStore(storeDir, createMockSecurityOps());

  const client = store.registerClient({
    client_name: 'Audience Test Client',
    redirect_uris: ['https://chatgpt.com/connector/oauth/callback'],
  });
  const verifier = 'aud-verifier-string-012345678901234567890123456789';
  const challenge = computeS256Challenge(verifier);

  // Token minted without resource/defaultResource has no aud claim -> must be rejected when expectedAudience is required
  const noAudCode = store.createAuthorizationCode({
    clientId: client.client_id,
    redirectUri: 'https://chatgpt.com/connector/oauth/callback',
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    scope: 'mcp:read',
    ownerConfirmed: true,
    resource: null,
  });
  const noAudTokens = store.exchangeAuthorizationCode({
    code: noAudCode,
    clientId: client.client_id,
    redirectUri: 'https://chatgpt.com/connector/oauth/callback',
    codeVerifier: verifier,
    resource: null,
    defaultResource: null,
  });
  const missingAudCheck = store.verifyAccessToken(noAudTokens.access_token, {
    expectedAudience: 'http://127.0.0.1:9999/mcp',
  });
  assert.equal(missingAudCheck.ok, false);
  assert.equal(missingAudCheck.code, 'INVALID_AUDIENCE');

  // Mismatched aud is also rejected
  const wrongAudCode = store.createAuthorizationCode({
    clientId: client.client_id,
    redirectUri: 'https://chatgpt.com/connector/oauth/callback',
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    scope: 'mcp:read',
    ownerConfirmed: true,
    resource: 'https://other.example/mcp',
  });
  const wrongAudTokens = store.exchangeAuthorizationCode({
    code: wrongAudCode,
    clientId: client.client_id,
    redirectUri: 'https://chatgpt.com/connector/oauth/callback',
    codeVerifier: verifier,
  });
  const wrongAudCheck = store.verifyAccessToken(wrongAudTokens.access_token, {
    expectedAudience: 'http://127.0.0.1:9999/mcp',
  });
  assert.equal(wrongAudCheck.ok, false);
  assert.equal(wrongAudCheck.code, 'INVALID_AUDIENCE');

  // HTTP server enforces aud on /mcp and preserves default audience across authorization_code -> refresh_token
  const srv = createMcpHttpServer(core, { port: 0, oauthOptions: createMockSecurityOps() });
  const info = await srv.start();
  t.after(() => srv.stop());
  const baseUrl = `http://127.0.0.1:${info.port}`;

  // Token signed by srv.oauthStore without aud is rejected 401 INVALID_AUDIENCE on POST /mcp
  const srvClient = srv.oauthStore.registerClient({
    client_name: 'Server Aud Test Client',
    redirect_uris: ['https://chatgpt.com/connector/oauth/callback'],
  });
  const srvNoAudCode = srv.oauthStore.createAuthorizationCode({
    clientId: srvClient.client_id,
    redirectUri: 'https://chatgpt.com/connector/oauth/callback',
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    scope: 'mcp:read',
    ownerConfirmed: true,
    resource: null,
  });
  const srvNoAudTokens = srv.oauthStore.exchangeAuthorizationCode({
    code: srvNoAudCode,
    clientId: srvClient.client_id,
    redirectUri: 'https://chatgpt.com/connector/oauth/callback',
    codeVerifier: verifier,
    resource: null,
    defaultResource: null,
  });
  const noAudHttp = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${srvNoAudTokens.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(noAudHttp.status, 401);
  assert.equal(noAudHttp.json.code, 'INVALID_AUDIENCE');

  // Full HTTP OAuth flow omitting resource defaults aud to `${baseUrl}/mcp` and preserves across refresh
  const { clientId: httpClientId, tokens: firstTokens } = await issueBearerViaHttp(baseUrl, { scope: 'mcp:read' });
  const firstCall = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${firstTokens.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  assert.equal(firstCall.status, 200);
  assert.equal(firstCall.json.result.tools.length, 9);

  const badRefresh = await httpRequest(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: firstTokens.refresh_token,
      client_id: httpClientId,
      resource: 'https://evil.example/mcp',
    }).toString(),
  });
  assert.equal(badRefresh.status, 400);
  assert.equal(badRefresh.json.error, 'invalid_target');

  const okRefresh = await httpRequest(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: firstTokens.refresh_token,
      client_id: httpClientId,
    }).toString(),
  });
  assert.equal(okRefresh.status, 200);
  const refreshedCall = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${okRefresh.json.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
  });
  assert.equal(refreshedCall.status, 200);
  assert.equal(refreshedCall.json.result.tools.length, 9);
});

test('Test 12: Tunnel supervisor passes tunnelToken via TUNNEL_TOKEN env only (never CLI args or health logs) and preserves Quick Tunnel', async (t) => {
  const { dataDir } = makeCore(t);
  const secretToken = 'super-secret-tunnel-token-xyz-987654';
  const spawns = [];

  const mockSpawnFn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = 42000 + spawns.length;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {
      child.emit('exit', 0, null);
    };
    spawns.push({ cmd, args, opts, child });
    return child;
  };

  const sup = createHttpsTunnelSupervisor({ dataDir, spawnFn: mockSpawnFn });
  await sup.start({
    localPort: 54321,
    provider: 'cloudflared',
    executable: 'C:\\tools\\cloudflared.exe',
    tunnelToken: secretToken,
  });

  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].args.includes('--token'), false);
  assert.equal(spawns[0].args.join(' ').includes(secretToken), false);
  assert.equal(spawns[0].opts.env.TUNNEL_TOKEN, secretToken);

  // Error containing secret is redacted in mcp-health.json
  sup.on('error', () => {});
  spawns[0].child.emit('error', new Error(`Spawn failed with ${secretToken}`));
  const healthPath = path.join(dataDir, 'mcp-health.json');
  const healthRaw = fs.readFileSync(healthPath, 'utf8');
  assert.equal(healthRaw.includes(secretToken), false);
  assert.equal(JSON.stringify(sup.getStatus()).includes(secretToken), false);
  await sup.stop();

  // Quick Tunnel mode preserved
  await sup.start({
    localPort: 54322,
    provider: 'cloudflared',
    executable: 'C:\\tools\\cloudflared.exe',
  });
  assert.equal(spawns.length, 2);
  assert.deepEqual(spawns[1].args, ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:54322']);
  await sup.stop();
});

test('Test 13: POST /oauth/authorize enforces mandatory gov_oauth_sid cookie equality and preserves session checks', async (t) => {
  const { core } = makeCore(t);
  let nowMs = 1_700_000_000_000;
  const srv = createMcpHttpServer(core, {
    host: '127.0.0.1',
    port: 0,
    nowMsFn: () => nowMs,
    publicOrigin: 'https://cookie-guard.trycloudflare.com',
    oauthOptions: { ...createMockSecurityOps(), nowMsFn: () => nowMs },
  });
  const info = await srv.start();
  t.after(() => srv.stop());
  const baseUrl = `http://127.0.0.1:${info.port}`;

  const reg = await httpRequest(`${baseUrl}/oauth/register`, {
    method: 'POST',
    headers: { Host: 'cookie-guard.trycloudflare.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Cookie Enforcement Client',
      redirect_uris: ['https://chatgpt.com/connector/oauth/cb'],
    }),
  });
  assert.equal(reg.status, 201);
  const clientId = reg.json.client_id;
  const redirectUri = 'https://chatgpt.com/connector/oauth/cb';
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = computeS256Challenge(verifier);

  const openAuth = async (state) => {
    const res = await httpRequest(
      `${baseUrl}/oauth/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&scope=${encodeURIComponent('mcp:read')}&state=${encodeURIComponent(state)}`,
      { method: 'GET', headers: { Host: 'cookie-guard.trycloudflare.com', 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' } }
    );
    assert.equal(res.status, 200);
    const csrf = res.text.match(/name="csrf" value="([a-f0-9]+)"/)[1];
    return csrf;
  };

  const csrf1 = await openAuth('st-cookie-1');
  const postHeaders = {
    Host: 'cookie-guard.trycloudflare.com',
    Origin: 'https://cookie-guard.trycloudflare.com',
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  const body1 = `csrf=${csrf1}&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=st-cookie-1&decision=approve`;

  // 1. Missing gov_oauth_sid cookie -> 400 invalid_request (session remains unconsumed)
  const missingCookie = await httpRequest(`${baseUrl}/oauth/authorize`, {
    method: 'POST',
    headers: postHeaders,
    body: body1,
  });
  assert.equal(missingCookie.status, 400);
  assert.equal(missingCookie.json.error, 'invalid_request');

  // 2. Mismatched gov_oauth_sid cookie -> 400 invalid_request (session remains unconsumed)
  const mismatchCookie = await httpRequest(`${baseUrl}/oauth/authorize`, {
    method: 'POST',
    headers: { ...postHeaders, Cookie: 'gov_oauth_sid=0000000000000000' },
    body: body1,
  });
  assert.equal(mismatchCookie.status, 400);
  assert.equal(mismatchCookie.json.error, 'invalid_request');

  // 3. Legitimate browser OAuth consent with matching cookie -> 302 code
  const validConsent = await httpRequest(`${baseUrl}/oauth/authorize`, {
    method: 'POST',
    headers: { ...postHeaders, Cookie: `gov_oauth_sid=${csrf1}` },
    body: body1,
  });
  assert.equal(validConsent.status, 302);
  assert.ok(new URL(validConsent.headers.location).searchParams.get('code'));

  // 4. Reused session with matching cookie -> 400 invalid_request
  const reusedConsent = await httpRequest(`${baseUrl}/oauth/authorize`, {
    method: 'POST',
    headers: { ...postHeaders, Cookie: `gov_oauth_sid=${csrf1}` },
    body: body1,
  });
  assert.equal(reusedConsent.status, 400);
  assert.equal(reusedConsent.json.error, 'invalid_request');

  // 5. Expired session with matching cookie -> 400 invalid_request
  const csrf2 = await openAuth('st-cookie-2');
  nowMs += 6 * 60 * 1000;
  const expiredConsent = await httpRequest(`${baseUrl}/oauth/authorize`, {
    method: 'POST',
    headers: { ...postHeaders, Cookie: `gov_oauth_sid=${csrf2}` },
    body: `csrf=${csrf2}&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=st-cookie-2&decision=approve`,
  });
  assert.equal(expiredConsent.status, 400);
  assert.equal(expiredConsent.json.error, 'invalid_request');
});

test('Test 14: Origin guard Fetch Metadata matrix (Sec-Fetch-Site, Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-User)', async (t) => {
  const { core } = makeCore(t);
  const srv = createMcpHttpServer(core, { host: '127.0.0.1', port: 0, oauthOptions: createMockSecurityOps() });
  const info = await srv.start();
  t.after(() => srv.stop());
  const baseUrl = `http://127.0.0.1:${info.port}`;
  const { tokens } = await issueBearerViaHttp(baseUrl, { scope: 'mcp:read' });
  const toolsBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

  const rejectedAuthCases = [
    { name: 'Sec-Fetch-Site: same-origin', extra: { 'Sec-Fetch-Site': 'same-origin' } },
    { name: 'Sec-Fetch-Dest: empty', extra: { 'Sec-Fetch-Dest': 'empty' } },
    { name: 'Sec-Fetch-User: ?1', extra: { 'Sec-Fetch-User': '?1' } },
    { name: 'Sec-Fetch-Mode: no-cors', extra: { 'Sec-Fetch-Mode': 'no-cors' } },
    { name: 'Sec-Fetch-Mode: same-origin', extra: { 'Sec-Fetch-Mode': 'same-origin' } },
    { name: 'Sec-Fetch-Mode: navigate', extra: { 'Sec-Fetch-Mode': 'navigate' } },
    { name: 'Sec-Fetch-Mode: cors + Sec-Fetch-Site: cross-site', extra: { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'cross-site' } },
    { name: 'Sec-Fetch-Mode: cors + Sec-Fetch-Dest: empty', extra: { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' } },
  ];

  for (const tc of rejectedAuthCases) {
    const res = await httpRequest(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        'Content-Type': 'application/json',
        ...tc.extra,
      },
      body: toolsBody,
    });
    assert.equal(res.status, 403, `Expected 403 for ${tc.name}`);
    assert.equal(res.json.code, 'FORBIDDEN_ORIGIN', `Expected FORBIDDEN_ORIGIN for ${tc.name}`);
  }

  // Unauthenticated Sec-Fetch-Mode: cors missing Origin -> 403 FORBIDDEN_ORIGIN
  const unauthCors = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Mode': 'cors' },
    body: toolsBody,
  });
  assert.equal(unauthCors.status, 403);
  assert.equal(unauthCors.json.code, 'FORBIDDEN_ORIGIN');

  // Unauthenticated without Sec-Fetch-* and missing Origin -> 401 UNAUTHORIZED
  const unauthPlain = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: toolsBody,
  });
  assert.equal(unauthPlain.status, 401);
  assert.equal(unauthPlain.json.code, 'UNAUTHORIZED');

  // Authenticated Node Undici / MCP SDK signature: ONLY Sec-Fetch-Mode: cors + valid Host + Bearer -> 200 OK
  const undiciOk = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      'Content-Type': 'application/json',
      'Sec-Fetch-Mode': 'cors',
    },
    body: toolsBody,
  });
  assert.equal(undiciOk.status, 200);
  assert.equal(undiciOk.json.result.tools.length, 9);
});

test('Test 15: All 9 tools over HTTP + SDK-aligned initialize header negotiation, Allow: POST, DELETE, WWW-Authenticate 403, and X-Correlation-Id', async (t) => {
  const { projDir, core } = makeCore(t);
  fs.mkdirSync(path.join(projDir, 'docs', 'planning'), { recursive: true });
  fs.writeFileSync(path.join(projDir, 'docs', 'README.md'), '# Test 15 Docs\n', 'utf8');
  fs.writeFileSync(path.join(projDir, 'docs', 'planning', 'PHASE-PLAN.md'), '# Phase Plan\n', 'utf8');
  fs.writeFileSync(path.join(projDir, 'reports', 'summary.md'), '# Report Summary\n', 'utf8');

  const srv = createMcpHttpServer(core, { host: '127.0.0.1', port: 0, oauthOptions: createMockSecurityOps() });
  const info = await srv.start();
  t.after(() => srv.stop());
  const baseUrl = `http://127.0.0.1:${info.port}`;

  const { tokens: roTokens } = await issueBearerViaHttp(baseUrl, { scope: 'mcp:read' });
  const { tokens: rwTokens } = await issueBearerViaHttp(baseUrl, { scope: 'mcp:read mcp:inbox:write' });

  // 1. initialize with newer MCP-Protocol-Version header negotiates cleanly via params.protocolVersion
  const initWithHeader = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${rwTokens.access_token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2026-07-28',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }),
  });
  assert.equal(initWithHeader.status, 200);
  assert.equal(initWithHeader.json.result.protocolVersion, '2025-11-25');
  assert.ok(initWithHeader.headers['x-correlation-id']);
  const sid = initWithHeader.headers['mcp-session-id'];
  assert.ok(sid);

  // Non-initialize with unsupported MCP-Protocol-Version header still fails closed 400 -32602
  const badFollowupVer = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${rwTokens.access_token}`,
      'Content-Type': 'application/json',
      'Mcp-Session-Id': sid,
      'MCP-Protocol-Version': '2026-07-28',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  assert.equal(badFollowupVer.status, 400);
  assert.equal(badFollowupVer.json.error.code, -32602);

  // 2. GET /mcp returns 405 with Allow: POST, DELETE
  const getMcp = await httpRequest(`${baseUrl}/mcp`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${rwTokens.access_token}` },
  });
  assert.equal(getMcp.status, 405);
  assert.equal(getMcp.headers.allow, 'POST, DELETE');

  // 3. 403 INSUFFICIENT_SCOPE includes WWW-Authenticate header
  const deniedWrite = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${roTokens.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'submit_task_inbox',
        arguments: {
          taskId: 'GOV-HTTP15-DENY',
          projectId: 'gov-test',
          phase: 'Phase 1',
          title: 'Denied write test',
          scope: 's',
          nonGoals: ['n'],
          dependencies: [],
          deliverables: ['d'],
          acceptanceCriteria: ['a'],
        },
      },
    }),
  });
  assert.equal(deniedWrite.status, 403);
  assert.match(String(deniedWrite.headers['www-authenticate'] || ''), /error="insufficient_scope"/);

  // 4. All 9 tools over HTTP
  const authHeaders = {
    Authorization: `Bearer ${rwTokens.access_token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'Mcp-Session-Id': sid,
  };

  const submitRes = await httpRequest(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'submit_task_inbox',
        arguments: {
          taskId: 'GOV-HTTP15-1',
          projectId: 'gov-test',
          phase: 'Phase 1',
          title: 'Verify all 9 tools over HTTP',
          scope: 'Verify write path in isolated test store.',
          nonGoals: ['No approval'],
          dependencies: [],
          deliverables: ['Inbox record'],
          acceptanceCriteria: ['INBOX_PENDING_OWNER_APPROVAL'],
        },
      },
    }),
  });
  assert.equal(submitRes.status, 200);
  assert.ok(submitRes.headers['x-correlation-id']);
  const submitPayload = JSON.parse(submitRes.json.result.content[0].text);
  assert.equal(submitPayload.ok, true);
  assert.equal(submitPayload.submission.status, 'INBOX_PENDING_OWNER_APPROVAL');

  const readCalls = [
    ['list_projects', {}],
    ['get_project_context', { projectId: 'gov-test' }],
    ['list_project_docs', { projectId: 'gov-test', limit: 20 }],
    ['read_project_file', { projectId: 'gov-test', relativePath: 'docs/README.md' }],
    ['list_tasks', { projectId: 'gov-test', limit: 20 }],
    ['get_task_detail', { projectId: 'gov-test', taskId: 'GOV-HTTP15-1' }],
    ['list_reports', { projectId: 'gov-test', limit: 20 }],
    ['get_local_evidence', { includeRuntimeState: true, limit: 10 }],
  ];
  for (let i = 0; i < readCalls.length; i++) {
    const [name, args] = readCalls[i];
    const r = await httpRequest(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 20 + i, method: 'tools/call', params: { name, arguments: args } }),
    });
    assert.equal(r.status, 200, `Expected HTTP 200 for ${name}`);
    assert.ok(r.headers['x-correlation-id'], `Expected X-Correlation-Id for ${name}`);
    assert.equal(r.json.result.isError, false, `Expected isError=false for ${name}`);
    const parsed = JSON.parse(r.json.result.content[0].text);
    assert.equal(parsed.ok, true, `Expected ok=true for ${name}`);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'content'), false, `Unexpected content key for ${name}`);
  }
});
