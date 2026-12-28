import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import * as ownerCli from '@governance/owner-cli';
import { createIsolatedTestDir } from '../../core/test/test-workspace.ts';
import * as mcpServerPkg from '../src/index.ts';
import { computeS256Challenge, createGovernanceHttpMcpServer } from '../src/index.ts';

const TTY = { stdinIsTty: true, stdoutIsTty: true };

async function registerClient(
  baseUrl: string,
  redirectUri = 'https://chatgpt.com/connector_platform_oauth_redirect',
  clientName = 'ChatGPT T15R',
) {
  return fetch(`${baseUrl}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
    }),
  });
}

test('T15R-1: OAuth authorize requires Owner CLI pairing code, renders consent page, enforces redirect_uri allowlist and client limit', async (t) => {
  const dir = createIsolatedTestDir(t, 't15r-1-oauth');
  const dataDir = path.join(dir, 'data');
  let nowMs = 1_760_000_000_000;

  const srv = await createGovernanceHttpMcpServer({
    dataDir,
    allowedRedirectUris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    maxRegisteredClients: 2,
    nowFn: () => nowMs,
  } as Parameters<typeof createGovernanceHttpMcpServer>[0]);

  try {
    // 1. redirect_uri allowlist
    const badReg = await registerClient(srv.baseUrl, 'https://evil.example.com/callback');
    assert.equal(badReg.status, 400);
    const badRegJson = (await badReg.json()) as { error: string };
    assert.equal(badRegJson.error, 'invalid_redirect_uri');

    // 2. maxRegisteredClients limit (max = 2, only Owner-approved slots are protected)
    const createPairing = (ownerCli as Record<string, unknown>).createOAuthPairingCode as (
      p: { dataDir: string; ttlMs?: number; maxAttempts?: number; nowMs?: number },
      tty: { stdinIsTty: boolean; stdoutIsTty: boolean },
    ) => { pairingId: string; pairingCode: string };
    assert.equal(typeof createPairing, 'function');

    const reg1 = await registerClient(srv.baseUrl);
    assert.equal(reg1.status, 201);
    const { client_id: clientId } = (await reg1.json()) as { client_id: string };

    const reg2 = await registerClient(srv.baseUrl);
    assert.equal(reg2.status, 201);
    const { client_id: clientId2 } = (await reg2.json()) as { client_id: string };

    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = computeS256Challenge(verifier);
    for (const cid of [clientId, clientId2]) {
      const pApprove = createPairing({ dataDir, nowMs }, TTY);
      const approveRes = await fetch(`${srv.baseUrl}/oauth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        redirect: 'manual',
        body: new URLSearchParams({
          client_id: cid,
          redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          scope: 'mcp:read',
          resource: srv.baseUrl,
          pairing_code: pApprove.pairingCode,
        }),
      });
      assert.equal(approveRes.status, 302);
    }

    const reg3 = await registerClient(srv.baseUrl);
    assert.equal(reg3.status, 429);
    const reg3Json = (await reg3.json()) as { error: string };
    assert.equal(reg3Json.error, 'too_many_clients');

    const authUrl = new URL(`${srv.baseUrl}/oauth/authorize`);
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', 'https://chatgpt.com/connector_platform_oauth_redirect');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('scope', 'mcp:read mcp:docs:write');
    authUrl.searchParams.set('resource', srv.baseUrl);
    authUrl.searchParams.set('state', 'st-t15r');

    // 3. GET /oauth/authorize must render consent HTML, NOT auto-issue 302 code
    const getAuth = await fetch(authUrl.toString(), { redirect: 'manual' });
    assert.equal(getAuth.status, 200);
    const html = await getAuth.text();
    assert.match(html, /ChatGPT T15R/);
    assert.match(html, /https:\/\/chatgpt\.com\/connector_platform_oauth_redirect/);
    assert.match(html, /mcp:read mcp:docs:write/);

    // 4. POST /oauth/authorize without pairing code or wrong code -> 403
    const pairing1 = createPairing({ dataDir, nowMs }, TTY);
    assert.ok(pairing1.pairingCode.length >= 24);

    const noCodePost = await fetch(`${srv.baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      redirect: 'manual',
      body: new URLSearchParams({
        client_id: clientId,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'mcp:read mcp:docs:write',
        resource: srv.baseUrl,
        state: 'st-t15r',
      }),
    });
    assert.equal(noCodePost.status, 403);

    // 5. Valid pairing code -> 302 with code, single-use
    const validPost = await fetch(`${srv.baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      redirect: 'manual',
      body: new URLSearchParams({
        client_id: clientId,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'mcp:read mcp:docs:write',
        resource: srv.baseUrl,
        state: 'st-t15r',
        pairing_code: pairing1.pairingCode,
      }),
    });
    assert.equal(validPost.status, 302);
    const code = new URL(validPost.headers.get('location') ?? '').searchParams.get('code') ?? '';
    assert.ok(code.startsWith('ac_'));

    // Reuse same pairing code -> 403
    const reusePost = await fetch(`${srv.baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      redirect: 'manual',
      body: new URLSearchParams({
        client_id: clientId,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'mcp:read mcp:docs:write',
        resource: srv.baseUrl,
        pairing_code: pairing1.pairingCode,
      }),
    });
    assert.equal(reusePost.status, 403);

    // 6. Expired pairing code (> 5 min) -> 403
    const pairing2 = createPairing({ dataDir, nowMs }, TTY);
    nowMs += 5 * 60_000 + 1;
    const expiredPost = await fetch(`${srv.baseUrl}/oauth/authorize`, {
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
        pairing_code: pairing2.pairingCode,
      }),
    });
    assert.equal(expiredPost.status, 403);

    // 7. Max attempts lockout (5 wrong tries locks out even valid code)
    const pairing3 = createPairing({ dataDir, nowMs, maxAttempts: 5 }, TTY);
    for (let i = 0; i < 5; i++) {
      const wrongPost = await fetch(`${srv.baseUrl}/oauth/authorize`, {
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
          pairing_code: `wrong-attempt-${i}`,
        }),
      });
      assert.equal(wrongPost.status, 403);
    }
    const lockedOutPost = await fetch(`${srv.baseUrl}/oauth/authorize`, {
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
        pairing_code: pairing3.pairingCode,
      }),
    });
    assert.equal(lockedOutPost.status, 403);
  } finally {
    await srv.close();
  }
});

test('T15R-2: Per-request McpServer handles concurrent POST /mcp requests without transport collision', async (t) => {
  const dir = createIsolatedTestDir(t, 't15r-2-concurrent');
  const dataDir = path.join(dir, 'data');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(wsRoot, 'docs', 'a.md'), '# A\n');
  ownerCli.approveWorkspaceRoots(
    {
      dataDir,
      workspaceId: 'ws-conc',
      name: 'ConcRepo',
      rootPath: wsRoot,
      allowedReadRoots: ['docs'],
      allowedDocRoots: ['docs'],
    },
    TTY,
  );

  const srv = await createGovernanceHttpMcpServer({ dataDir });
  try {
    const reg = await (await registerClient(srv.baseUrl)).json() as { client_id: string };
    const verifier = crypto.randomBytes(32).toString('base64url');
    const pairing = ownerCli.createOAuthPairingCode({ dataDir }, TTY);
    const authRes = await fetch(`${srv.baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      redirect: 'manual',
      body: new URLSearchParams({
        client_id: reg.client_id,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_challenge: computeS256Challenge(verifier),
        code_challenge_method: 'S256',
        scope: 'mcp:read',
        resource: srv.baseUrl,
        pairing_code: pairing.pairingCode,
      }),
    });
    const code = new URL(authRes.headers.get('location') ?? '').searchParams.get('code') ?? '';
    const tok = await (
      await fetch(`${srv.baseUrl}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: reg.client_id,
          redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
          code_verifier: verifier,
          resource: srv.baseUrl,
        }),
      })
    ).json() as { access_token: string };

    const makeCall = (id: number, name: string, args: Record<string, unknown>) =>
      fetch(`${srv.baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok.access_token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
      });

    const [r1, r2] = await Promise.all([
      makeCall(101, 'list_workspaces', {}),
      makeCall(102, 'read_project_file', { workspaceId: 'ws-conc', filePath: 'docs/a.md' }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const j1 = (await r1.json()) as { id: number; result: { content: Array<{ text: string }> } };
    const j2 = (await r2.json()) as { id: number; result: { content: Array<{ text: string }> } };
    assert.equal(j1.id, 101);
    assert.equal(j2.id, 102);
    assert.equal(JSON.parse(j1.result.content[0].text).workspaces[0].workspaceId, 'ws-conc');
    assert.match(JSON.parse(j2.result.content[0].text).fileText, /# A/);
  } finally {
    await srv.close();
  }
});

test('T15R-3: publicBaseUrl configures issuer/resource/metadata and Host allowlist while binding 127.0.0.1, plus HTTP CLI parser', async (t) => {
  const dir = createIsolatedTestDir(t, 't15r-3-public-url');
  const dataDir = path.join(dir, 'data');

  const srv = await createGovernanceHttpMcpServer({
    dataDir,
    publicBaseUrl: 'https://mcp.example.test/',
  } as Parameters<typeof createGovernanceHttpMcpServer>[0]);

  try {
    assert.ok(srv.baseUrl.startsWith('http://127.0.0.1:'));
    const pr = (await (await fetch(`${srv.baseUrl}/.well-known/oauth-protected-resource`)).json()) as {
      resource: string;
      authorization_servers: string[];
    };
    assert.equal(pr.resource, 'https://mcp.example.test');
    assert.deepEqual(pr.authorization_servers, ['https://mcp.example.test']);

    const asMeta = (await (await fetch(`${srv.baseUrl}/.well-known/oauth-authorization-server`)).json()) as {
      issuer: string;
      token_endpoint: string;
    };
    assert.equal(asMeta.issuer, 'https://mcp.example.test');
    assert.equal(asMeta.token_endpoint, 'https://mcp.example.test/oauth/token');

    const rawHostReq = (hostHeader: string) =>
      new Promise<{ status: number }>((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port: srv.port,
            method: 'GET',
            path: '/.well-known/oauth-protected-resource',
            headers: { Host: hostHeader },
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve({ status: res.statusCode ?? 0 }));
          },
        );
        req.on('error', reject);
        req.end();
      });

    assert.equal((await rawHostReq('mcp.example.test')).status, 200);
    assert.equal((await rawHostReq('evil.example.test')).status, 403);

    const parseHttpCliArgs = (mcpServerPkg as Record<string, unknown>).parseHttpCliArgs as (
      argv: string[],
    ) => { dataDir: string; port?: number; publicBaseUrl?: string };
    assert.equal(typeof parseHttpCliArgs, 'function');
    const parsed = parseHttpCliArgs([
      '--data-dir',
      dataDir,
      '--port',
      '4321',
      '--public-base-url',
      'https://mcp.example.test',
    ]);
    assert.equal(parsed.dataDir, dataDir);
    assert.equal(parsed.port, 4321);
    assert.equal(parsed.publicBaseUrl, 'https://mcp.example.test');
  } finally {
    await srv.close();
  }
});

test('T15R-4: Idempotency keys bind full request hash and return IDEMPOTENCY_CONFLICT on payload mismatch for doc tools and broker', async (t) => {
  const dir = createIsolatedTestDir(t, 't15r-4-idempotency');
  const dataDir = path.join(dir, 'data');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });
  ownerCli.approveWorkspaceRoots(
    {
      dataDir,
      workspaceId: 'ws-idem',
      name: 'IdemRepo',
      rootPath: wsRoot,
      allowedReadRoots: ['docs'],
      allowedDocRoots: ['docs'],
    },
    TTY,
  );

  const srv = await createGovernanceHttpMcpServer({ dataDir });
  try {
    let handlerCalls = 0;
    srv.broker.registerAppHandler(async (req) => {
      handlerCalls += 1;
      return { ok: true, result: { title: req.payload.title }, evidenceId: `ev-${handlerCalls}` };
    });

    const reg = (await (await registerClient(srv.baseUrl)).json()) as { client_id: string };
    const verifier = crypto.randomBytes(32).toString('base64url');
    const pairing = ownerCli.createOAuthPairingCode({ dataDir }, TTY);
    const authRes = await fetch(`${srv.baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      redirect: 'manual',
      body: new URLSearchParams({
        client_id: reg.client_id,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_challenge: computeS256Challenge(verifier),
        code_challenge_method: 'S256',
        scope: 'mcp:read mcp:docs:write mcp:app:write',
        resource: srv.baseUrl,
        pairing_code: pairing.pairingCode,
      }),
    });
    const code = new URL(authRes.headers.get('location') ?? '').searchParams.get('code') ?? '';
    const tok = (await (
      await fetch(`${srv.baseUrl}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: reg.client_id,
          redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
          code_verifier: verifier,
          resource: srv.baseUrl,
        }),
      })
    ).json()) as { access_token: string };

    const callTool = async (id: number, name: string, args: Record<string, unknown>) => {
      const r = await fetch(`${srv.baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok.access_token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
      });
      const j = (await r.json()) as { result: { content: Array<{ text: string }> } };
      return JSON.parse(j.result.content[0].text) as Record<string, unknown>;
    };

    // Doc tools: create -> replay -> conflict
    const docCreate1 = await callTool(1, 'create_doc_file', {
      workspaceId: 'ws-idem',
      filePath: 'docs/note.md',
      content: '# V1\n',
      idempotencyKey: 'doc-k1',
    });
    assert.equal(docCreate1.ok, true);

    const docReplay = await callTool(2, 'create_doc_file', {
      workspaceId: 'ws-idem',
      filePath: 'docs/note.md',
      content: '# V1\n',
      idempotencyKey: 'doc-k1',
    });
    assert.equal(docReplay.ok, true);
    assert.equal(docReplay.replayedIdempotency, true);

    const docConflict = await callTool(3, 'create_doc_file', {
      workspaceId: 'ws-idem',
      filePath: 'docs/note.md',
      content: '# V2 DIFFERENT\n',
      idempotencyKey: 'doc-k1',
    });
    assert.equal(docConflict.ok, false);
    assert.equal(docConflict.code, 'IDEMPOTENCY_CONFLICT');
    assert.equal(fs.readFileSync(path.join(wsRoot, 'docs', 'note.md'), 'utf8'), '# V1\n');

    // Mode A broker: submit -> replay -> conflict
    const brk1 = await callTool(4, 'submit_work_request', {
      workspaceId: 'ws-idem',
      title: 'Task A',
      description: 'Desc A',
      idempotencyKey: 'brk-k1',
    });
    assert.equal(brk1.ok, true);
    assert.equal(handlerCalls, 1);

    const brkReplay = await callTool(5, 'submit_work_request', {
      workspaceId: 'ws-idem',
      title: 'Task A',
      description: 'Desc A',
      idempotencyKey: 'brk-k1',
    });
    assert.equal(brkReplay.ok, true);
    assert.equal(brkReplay.deduplicated, true);
    assert.equal(handlerCalls, 1);

    const brkConflict = await callTool(6, 'submit_work_request', {
      workspaceId: 'ws-idem',
      title: 'Task B DIFFERENT',
      description: 'Desc A',
      idempotencyKey: 'brk-k1',
    });
    assert.equal(brkConflict.ok, false);
    assert.equal(brkConflict.code, 'IDEMPOTENCY_CONFLICT');
    assert.equal(handlerCalls, 1);
  } finally {
    await srv.close();
  }
});

test('T15R-5: Owner CLI prints summary and requires re-typing workspaceId or profileId before writing approval', async (t) => {
  const dir = createIsolatedTestDir(t, 't15r-5-owner-cli-confirm');
  const dataDir = path.join(dir, 'data');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });

  const manifestPath = path.join(dir, 'profile.json');
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      profileId: 'prof-confirm',
      profileVersion: '1.0.0',
      executable: process.execPath,
      args: ['-v'],
      cwd: wsRoot,
      envAllowlist: ['SystemRoot'],
      timeoutMs: 3000,
      maxOutputBytes: 4096,
    }),
  );

  // Wrong workspaceId confirmation -> rejects & writes nothing
  const wsOutputs1: string[] = [];
  await assert.rejects(
    () =>
      Promise.resolve(
        (ownerCli.runOwnerCli as Function)(
          ['approve-workspace', '--data-dir', dataDir, '--workspace-id', 'ws-confirm', '--root', wsRoot],
          TTY,
          {
            writeOut: (s: string) => wsOutputs1.push(s),
            prompt: async () => 'wrong-id',
          },
        ),
      ),
    /OWNER_CONFIRMATION_MISMATCH/,
  );
  assert.match(wsOutputs1.join(''), /ws-confirm/);
  assert.equal(fs.existsSync(path.join(dataDir, 'approvals', 'workspaces', 'ws-confirm.json')), false);

  // Exact workspaceId confirmation -> writes approval
  const wsOutputs2: string[] = [];
  await (ownerCli.runOwnerCli as Function)(
    ['approve-workspace', '--data-dir', dataDir, '--workspace-id', 'ws-confirm', '--root', wsRoot],
    TTY,
    {
      writeOut: (s: string) => wsOutputs2.push(s),
      prompt: async () => 'ws-confirm',
    },
  );
  assert.equal(fs.existsSync(path.join(dataDir, 'approvals', 'workspaces', 'ws-confirm.json')), true);

  // Wrong profileId confirmation -> rejects & writes nothing
  const profOutputs1: string[] = [];
  await assert.rejects(
    () =>
      Promise.resolve(
        (ownerCli.runOwnerCli as Function)(
          ['approve-profile', '--data-dir', dataDir, '--manifest', manifestPath],
          TTY,
          {
            writeOut: (s: string) => profOutputs1.push(s),
            prompt: async () => 'wrong-prof',
          },
        ),
      ),
    /OWNER_CONFIRMATION_MISMATCH/,
  );
  assert.match(profOutputs1.join(''), /prof-confirm/);
  assert.equal(fs.existsSync(path.join(dataDir, 'approvals', 'profiles', 'prof-confirm.json')), false);

  // Exact profileId confirmation -> writes approval
  await (ownerCli.runOwnerCli as Function)(
    ['approve-profile', '--data-dir', dataDir, '--manifest', manifestPath],
    TTY,
    {
      writeOut: () => {},
      prompt: async () => 'prof-confirm',
    },
  );
  assert.equal(fs.existsSync(path.join(dataDir, 'approvals', 'profiles', 'prof-confirm.json')), true);
});

test('T15R-6: run_validation_profile does not block event loop while read tools run concurrently', async (t) => {
  const dir = createIsolatedTestDir(t, 't15r-6-nonblocking-val');
  const dataDir = path.join(dir, 'data');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });

  ownerCli.approveWorkspaceRoots(
    {
      dataDir,
      workspaceId: 'ws-nb',
      name: 'NonBlockRepo',
      rootPath: wsRoot,
      allowedReadRoots: ['docs'],
      allowedDocRoots: ['docs'],
    },
    TTY,
  );
  ownerCli.approveValidationManifest(
    {
      dataDir,
      manifest: {
        profileId: 'slow-val',
        profileVersion: '1.0.0',
        executable: process.execPath,
        args: ['-e', 'setTimeout(() => console.log("ASYNC_VAL_OK"), 1200)'],
        cwd: wsRoot,
        envAllowlist: ['SystemRoot'],
        timeoutMs: 15000,
        maxOutputBytes: 4096,
      },
    },
    TTY,
  );

  const srv = await createGovernanceHttpMcpServer({ dataDir });
  try {
    const reg = (await (await registerClient(srv.baseUrl)).json()) as { client_id: string };
    const verifier = crypto.randomBytes(32).toString('base64url');
    const pairing = ownerCli.createOAuthPairingCode({ dataDir }, TTY);
    const authRes = await fetch(`${srv.baseUrl}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      redirect: 'manual',
      body: new URLSearchParams({
        client_id: reg.client_id,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        code_challenge: computeS256Challenge(verifier),
        code_challenge_method: 'S256',
        scope: 'mcp:read mcp:validate',
        resource: srv.baseUrl,
        pairing_code: pairing.pairingCode,
      }),
    });
    const code = new URL(authRes.headers.get('location') ?? '').searchParams.get('code') ?? '';
    const tok = (await (
      await fetch(`${srv.baseUrl}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: reg.client_id,
          redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
          code_verifier: verifier,
          resource: srv.baseUrl,
        }),
      })
    ).json()) as { access_token: string };

    const postMcp = (id: number, name: string, args: Record<string, unknown>) =>
      fetch(`${srv.baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok.access_token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
      });

    let valFinishedAt = 0;
    const valPromise = postMcp(1, 'run_validation_profile', { profileId: 'slow-val' }).then(async (res) => {
      valFinishedAt = Date.now();
      return { status: res.status, json: (await res.json()) as { result: { content: Array<{ text: string }> } } };
    });

    await new Promise((r) => setTimeout(r, 150));
    const readRes = await postMcp(2, 'list_workspaces', {});
    const readFinishedAt = Date.now();
    assert.equal(readRes.status, 200);

    const valResult = await valPromise;
    assert.equal(valResult.status, 200);
    assert.ok(
      readFinishedAt < valFinishedAt,
      `Expected read (${readFinishedAt}) to finish before validation (${valFinishedAt})`,
    );
    const valPayload = JSON.parse(valResult.json.result.content[0].text) as { ok: boolean; stdout: string };
    assert.equal(valPayload.ok, true);
    assert.match(valPayload.stdout, /ASYNC_VAL_OK/);
  } finally {
    await srv.close();
  }
});
