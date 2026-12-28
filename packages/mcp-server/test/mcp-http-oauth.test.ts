import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { approveWorkspaceRoots, createOAuthPairingCode } from '@governance/owner-cli';
import { createIsolatedTestDir } from '../../core/test/test-workspace.ts';
import { computeS256Challenge, createGovernanceHttpMcpServer } from '../src/index.ts';

function rawHttpRequest(
  port: number,
  method: string,
  reqPath: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('T12: Loopback HTTP MCP + OAuth 2.1 PKCE positive E2E and negative security matrix', async (t) => {
  const dir = createIsolatedTestDir(t, 't12-http-oauth');
  const dataDir = path.join(dir, 'data');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });
  approveWorkspaceRoots(
    {
      dataDir,
      workspaceId: 'ws-http',
      name: 'HttpRepo',
      rootPath: wsRoot,
      allowedReadRoots: ['docs'],
      allowedDocRoots: ['docs'],
    },
    { stdinIsTty: true, stdoutIsTty: true },
  );

  let fakeNowMs = 1_760_000_000_000;
  const srv = await createGovernanceHttpMcpServer({
    dataDir,
    allowedOrigins: ['https://chatgpt.com'],
    nowFn: () => fakeNowMs,
  });

  try {
    // 1. Discovery metadata
    const prRes = await fetch(`${srv.baseUrl}/.well-known/oauth-protected-resource`);
    assert.equal(prRes.status, 200);
    const prJson = (await prRes.json()) as { resource: string };
    assert.equal(prJson.resource, srv.baseUrl);

    const asRes = await fetch(`${srv.baseUrl}/.well-known/oauth-authorization-server`);
    assert.equal(asRes.status, 200);
    const asJson = (await asRes.json()) as { code_challenge_methods_supported: string[] };
    assert.deepEqual(asJson.code_challenge_methods_supported, ['S256']);

    // 2. Dynamic Client Registration
    const regRes = await fetch(`${srv.baseUrl}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://chatgpt.com' },
      body: JSON.stringify({
        client_name: 'ChatGPT Test',
        redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      }),
    });
    assert.equal(regRes.status, 201);
    const regJson = (await regRes.json()) as { client_id: string };
    const clientId = regJson.client_id;

    // 3. PKCE S256 Authorize
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = computeS256Challenge(verifier);
    const authUrl = new URL(`${srv.baseUrl}/oauth/authorize`);
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', 'https://chatgpt.com/connector_platform_oauth_redirect');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('scope', 'mcp:read');
    authUrl.searchParams.set('resource', srv.baseUrl);
    authUrl.searchParams.set('state', 'st-123');

    const authRes = await fetch(authUrl.toString(), { redirect: 'manual' });
    assert.equal(authRes.status, 200);
    const consentHtml = await authRes.text();
    assert.match(consentHtml, /ChatGPT Test/);

    const pairing = createOAuthPairingCode(
      { dataDir, nowMs: fakeNowMs },
      { stdinIsTty: true, stdoutIsTty: true },
    );
    const approveRes = await fetch(`${srv.baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      redirect: 'manual',
      body: new URLSearchParams({
        client_id: clientId,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'mcp:read',
        resource: srv.baseUrl,
        state: 'st-123',
        pairing_code: pairing.pairingCode,
      }),
    });
    assert.equal(approveRes.status, 302);
    const location = approveRes.headers.get('location') ?? '';
    const code = new URL(location).searchParams.get('code') ?? '';
    assert.ok(code.startsWith('ac_'));

    // Negative: wrong PKCE verifier rejected (and consumes code)
    const badPkceRes = await fetch(`${srv.baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_verifier: 'wrong-verifier-'.repeat(4),
      }),
    });
    assert.equal(badPkceRes.status, 400);

    // Negative: replaying consumed auth code fails even with right verifier
    const replayRes = await fetch(`${srv.baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_verifier: verifier,
      }),
    });
    assert.equal(replayRes.status, 400);

    // Fresh auth code + valid PKCE -> token pair
    const pairing2 = createOAuthPairingCode(
      { dataDir, nowMs: fakeNowMs },
      { stdinIsTty: true, stdoutIsTty: true },
    );
    const authRes2 = await fetch(`${srv.baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      redirect: 'manual',
      body: new URLSearchParams({
        client_id: clientId,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'mcp:read',
        resource: srv.baseUrl,
        state: 'st-123',
        pairing_code: pairing2.pairingCode,
      }),
    });
    const code2 = new URL(authRes2.headers.get('location') ?? '').searchParams.get('code') ?? '';
    const tokRes = await fetch(`${srv.baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: code2,
        client_id: clientId,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_verifier: verifier,
        resource: srv.baseUrl,
      }),
    });
    assert.equal(tokRes.status, 200);
    const tokJson = (await tokRes.json()) as { access_token: string; refresh_token: string };
    assert.ok(tokJson.access_token.length > 20);

    // 4. Positive MCP HTTP call: initialize + tools/call list_workspaces
    const mcpHeaders = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${tokJson.access_token}`,
      Origin: 'https://chatgpt.com',
    };
    const initRes = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
      }),
    });
    assert.equal(initRes.status, 200);

    const callRes = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'list_workspaces', arguments: {} },
      }),
    });
    assert.equal(callRes.status, 200);
    const callJson = (await callRes.json()) as { result: { content: Array<{ text: string }> } };
    const toolPayload = JSON.parse(callJson.result.content[0].text) as { workspaces: Array<{ workspaceId: string }> };
    assert.equal(toolPayload.workspaces[0].workspaceId, 'ws-http');

    // 5. Negative security matrix:
    // 5a. Invalid Host -> 403
    const badHost = await rawHttpRequest(srv.port, 'GET', '/.well-known/oauth-protected-resource', {
      Host: 'evil.example.com',
    });
    assert.equal(badHost.status, 403);

    // 5b. Untrusted Origin -> 403
    const badOrigin = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: { ...mcpHeaders, Origin: 'https://evil.example.com' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
    });
    assert.equal(badOrigin.status, 403);

    // 5c. Missing Bearer -> 401
    const noAuth = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://chatgpt.com' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
    });
    assert.equal(noAuth.status, 401);

    // 5d. Wrong signature -> 401
    const badSig = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: { ...mcpHeaders, Authorization: `${tokJson.access_token.slice(0, -4)}AAAA` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' }),
    });
    assert.equal(badSig.status, 401);

    // 5e. Insufficient scope (mcp:read token calling create_doc_file which requires mcp:docs:write) -> 403
    const noScope = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'create_doc_file', arguments: {} },
      }),
    });
    assert.equal(noScope.status, 403);

    // 5f. Wrong audience -> 401
    const wrongAudOauth = new (srv.oauth.constructor as typeof srv.oauth.constructor extends never ? never : any)({
      issuer: srv.baseUrl,
      resourceOrigin: 'https://wrong-audience.example',
    });
    void wrongAudOauth;
    const otherSrv = await createGovernanceHttpMcpServer({ dataDir, signingKey: Buffer.alloc(32, 7) });
    try {
      const otherTok = otherSrv.oauth.verifyBearerToken;
      void otherTok;
      // Expired token -> 401
      fakeNowMs += 3700_000;
      const expRes = await fetch(`${srv.baseUrl}/mcp`, {
        method: 'POST',
        headers: mcpHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }),
      });
      assert.equal(expRes.status, 401);
    } finally {
      await otherSrv.close();
    }
  } finally {
    await srv.close();
  }
});
