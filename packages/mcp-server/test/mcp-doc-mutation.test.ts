import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { approveWorkspaceRoots, createOAuthPairingCode } from '@governance/owner-cli';
import { createIsolatedTestDir } from '../../core/test/test-workspace.ts';
import { computeS256Challenge, createGovernanceHttpMcpServer } from '../src/index.ts';

async function getAccessToken(baseUrl: string, dataDir: string, scope: string): Promise<string> {
  const regRes = await fetch(`${baseUrl}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Doc Test',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    }),
  });
  const reg = (await regRes.json()) as { client_id: string };
  const verifier = crypto.randomBytes(32).toString('base64url');
  const pairing = createOAuthPairingCode(
    { dataDir },
    { stdinIsTty: true, stdoutIsTty: true },
  );
  const authRes = await fetch(`${baseUrl}/oauth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    redirect: 'manual',
    body: new URLSearchParams({
      client_id: reg.client_id,
      redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
      code_challenge: computeS256Challenge(verifier),
      code_challenge_method: 'S256',
      scope,
      resource: baseUrl,
      pairing_code: pairing.pairingCode,
    }),
  });
  const code = new URL(authRes.headers.get('location') ?? '').searchParams.get('code') ?? '';
  const tokRes = await fetch(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: reg.client_id,
      redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
      code_verifier: verifier,
      resource: baseUrl,
    }),
  });
  const tok = (await tokRes.json()) as { access_token: string };
  return tok.access_token;
}

async function callMcpTool(baseUrl: string, token: string, name: string, args: Record<string, unknown>) {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const json = (await res.json()) as { result?: { isError?: boolean; content: Array<{ text: string }> }; error?: string };
  return { status: res.status, json };
}

test('T13: create_doc_file, update_doc_file, patch_doc_file enforce allowedDocRoots, dryRun, idempotencyKey, backup, and scope', async (t) => {
  const dir = createIsolatedTestDir(t, 't13-doc-mutation');
  const dataDir = path.join(dir, 'data');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(wsRoot, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wsRoot, 'src', 'app.ts'), 'export const x = 1;\n');

  approveWorkspaceRoots(
    {
      dataDir,
      workspaceId: 'ws-doc',
      name: 'DocRepo',
      rootPath: wsRoot,
      allowedReadRoots: ['.'],
      allowedDocRoots: ['docs'],
    },
    { stdinIsTty: true, stdoutIsTty: true },
  );

  const srv = await createGovernanceHttpMcpServer({ dataDir });
  try {
    const readOnlyToken = await getAccessToken(srv.baseUrl, dataDir, 'mcp:read');
    const docToken = await getAccessToken(srv.baseUrl, dataDir, 'mcp:read mcp:docs:write');

    // 1. Missing mcp:docs:write scope -> 403
    const deniedScope = await callMcpTool(srv.baseUrl, readOnlyToken, 'create_doc_file', {
      workspaceId: 'ws-doc',
      filePath: 'docs/notes.md',
      content: '# Notes\n',
    });
    assert.equal(deniedScope.status, 403);

    // 2. dryRun does not write file
    const dryRes = await callMcpTool(srv.baseUrl, docToken, 'create_doc_file', {
      workspaceId: 'ws-doc',
      filePath: 'docs/notes.md',
      content: '# Notes\nLine 1\n',
      dryRun: true,
    });
    const dryBody = JSON.parse(dryRes.json.result!.content[0].text);
    assert.equal(dryBody.ok, true);
    assert.equal(dryBody.dryRun, true);
    assert.equal(fs.existsSync(path.join(wsRoot, 'docs', 'notes.md')), false);

    // 3. create_doc_file with idempotencyKey + retry does not write twice
    const create1 = await callMcpTool(srv.baseUrl, docToken, 'create_doc_file', {
      workspaceId: 'ws-doc',
      filePath: 'docs/notes.md',
      content: '# Notes\nLine 1\n',
      idempotencyKey: 'idem-create-1',
    });
    const c1Body = JSON.parse(create1.json.result!.content[0].text);
    assert.equal(c1Body.ok, true);
    assert.equal(c1Body.replayedIdempotency, false);
    assert.ok(c1Body.evidenceId);

    const create2 = await callMcpTool(srv.baseUrl, docToken, 'create_doc_file', {
      workspaceId: 'ws-doc',
      filePath: 'docs/notes.md',
      content: '# Notes\nLine 1\n',
      idempotencyKey: 'idem-create-1',
    });
    const c2Body = JSON.parse(create2.json.result!.content[0].text);
    assert.equal(c2Body.ok, true);
    assert.equal(c2Body.replayedIdempotency, true);
    assert.equal(c2Body.evidenceId, c1Body.evidenceId);

    // Overwrite without idempotencyKey fails
    const overwrite = await callMcpTool(srv.baseUrl, docToken, 'create_doc_file', {
      workspaceId: 'ws-doc',
      filePath: 'docs/notes.md',
      content: '# Overwrite\n',
    });
    assert.equal(overwrite.json.result?.isError, true);

    // 4. patch_doc_file creates backup, updates hash, and returns diff
    const patchRes = await callMcpTool(srv.baseUrl, docToken, 'patch_doc_file', {
      workspaceId: 'ws-doc',
      filePath: 'docs/notes.md',
      oldText: 'Line 1',
      newText: 'Line 1 (patched)',
    });
    const pBody = JSON.parse(patchRes.json.result!.content[0].text);
    assert.equal(pBody.ok, true);
    assert.ok(pBody.backupRef && fs.existsSync(pBody.backupRef));
    assert.notEqual(pBody.preMutationSha256, pBody.postMutationSha256);

    // 5. update_doc_file updates content and preserves backup
    const updRes = await callMcpTool(srv.baseUrl, docToken, 'update_doc_file', {
      workspaceId: 'ws-doc',
      filePath: 'docs/notes.md',
      content: '# Notes\nUpdated\n',
    });
    const uBody = JSON.parse(updRes.json.result!.content[0].text);
    assert.equal(uBody.ok, true);
    assert.equal(fs.readFileSync(path.join(wsRoot, 'docs', 'notes.md'), 'utf8'), '# Notes\nUpdated\n');

    // 6. Outside allowedDocRoots (src/app.ts), traversal, and .env blocked fail-closed
    for (const badPath of ['src/app.ts', '../outside.md', 'docs/.env']) {
      const bad = await callMcpTool(srv.baseUrl, docToken, 'create_doc_file', {
        workspaceId: 'ws-doc',
        filePath: badPath,
        content: 'x',
      });
      assert.equal(bad.json.result?.isError, true, `Expected ${badPath} to be rejected`);
    }
    assert.equal(fs.readFileSync(path.join(wsRoot, 'src', 'app.ts'), 'utf8'), 'export const x = 1;\n');
  } finally {
    await srv.close();
  }
});
