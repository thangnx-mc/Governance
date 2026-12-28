import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { approveValidationManifest, createOAuthPairingCode } from '@governance/owner-cli';
import { createIsolatedTestDir } from '../../core/test/test-workspace.ts';
import { computeS256Challenge, createGovernanceHttpMcpServer } from '../src/index.ts';

async function getAccessToken(baseUrl: string, dataDir: string, scope: string): Promise<string> {
  const regRes = await fetch(`${baseUrl}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Validation Test',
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

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

test('T14: run_validation_profile verifies DPAPI+HMAC manifest, binds commitSha+evidenceId, rejects tampering, and kills process tree on timeout', async (t) => {
  const dir = createIsolatedTestDir(t, 't14-validation-profile');
  const dataDir = path.join(dir, 'data');
  const wsRoot = path.join(dir, 'repo');
  fs.mkdirSync(wsRoot, { recursive: true });

  execFileSync('git', ['init', '-b', 'main'], { cwd: wsRoot, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: wsRoot, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: wsRoot, windowsHide: true });
  fs.writeFileSync(path.join(wsRoot, 'README.md'), '# Repo\n');
  execFileSync('git', ['add', 'README.md'], { cwd: wsRoot, windowsHide: true });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: wsRoot, windowsHide: true });
  const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wsRoot, encoding: 'utf8', windowsHide: true }).trim();

  const tty = { stdinIsTty: true, stdoutIsTty: true };
  approveValidationManifest(
    {
      dataDir,
      manifest: {
        profileId: 'node-ok',
        profileVersion: '1.0.0',
        executable: process.execPath,
        args: ['-e', 'console.log("VALIDATION_OK")'],
        cwd: wsRoot,
        envAllowlist: ['SystemRoot'],
        timeoutMs: 5000,
        maxOutputBytes: 4096,
      },
    },
    tty,
  );

  const pidFile = path.join(dir, 'timeout-pids.json');
  const treeScript = [
    `const fs = require('fs');`,
    `const { spawn } = require('child_process');`,
    `const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore', windowsHide: true });`,
    `fs.writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ parentPid: process.pid, childPid: child.pid }));`,
    `setTimeout(() => {}, 20000);`,
  ].join(' ');
  approveValidationManifest(
    {
      dataDir,
      manifest: {
        profileId: 'tree-timeout',
        profileVersion: '1.0.0',
        executable: process.execPath,
        args: ['-e', treeScript],
        cwd: wsRoot,
        envAllowlist: ['SystemRoot'],
        timeoutMs: 600,
        maxOutputBytes: 4096,
      },
    },
    tty,
  );

  const srv = await createGovernanceHttpMcpServer({ dataDir });
  try {
    const readToken = await getAccessToken(srv.baseUrl, dataDir, 'mcp:read');
    const valToken = await getAccessToken(srv.baseUrl, dataDir, 'mcp:read mcp:validate');

    // 1. Missing mcp:validate scope -> 403
    const denied = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${readToken}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'run_validation_profile', arguments: { profileId: 'node-ok' } },
      }),
    });
    assert.equal(denied.status, 403);

    // 2. Approved profile runs cleanly and returns commitSha + evidenceId
    const okRes = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${valToken}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'run_validation_profile', arguments: { profileId: 'node-ok' } },
      }),
    });
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as { result: { content: Array<{ text: string }> } };
    const okBody = JSON.parse(okJson.result.content[0].text);
    assert.equal(okBody.ok, true);
    assert.equal(okBody.exitCode, 0);
    assert.equal(okBody.commitSha, headSha);
    assert.ok(okBody.evidenceId);
    assert.match(okBody.stdout, /VALIDATION_OK/);

    // 3. Tampered profile on disk is rejected fail-closed
    const profPath = path.join(dataDir, 'approvals', 'profiles', 'node-ok.json');
    const orig = fs.readFileSync(profPath, 'utf8');
    const tampered = JSON.parse(orig) as { manifest: { args: string[] } };
    tampered.manifest.args = ['-e', 'console.log("PWNED")'];
    fs.writeFileSync(profPath, JSON.stringify(tampered, null, 2));
    const tamperRes = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${valToken}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'run_validation_profile', arguments: { profileId: 'node-ok' } },
      }),
    });
    const tamperJson = (await tamperRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    assert.equal(tamperJson.result.isError, true);
    assert.match(tamperJson.result.content[0].text, /OWNER_APPROVAL_HMAC_INVALID/);
    fs.writeFileSync(profPath, orig);

    // 4. Timeout kills entire process tree (parent + child)
    const toRes = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${valToken}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'run_validation_profile', arguments: { profileId: 'tree-timeout' } },
      }),
    });
    const toJson = (await toRes.json()) as { result: { content: Array<{ text: string }> } };
    const toBody = JSON.parse(toJson.result.content[0].text);
    assert.equal(toBody.ok, false);
    assert.equal(toBody.timedOut, true);
    if (fs.existsSync(pidFile)) {
      const pids = JSON.parse(fs.readFileSync(pidFile, 'utf8')) as { parentPid: number; childPid: number };
      assert.equal(isPidAlive(pids.parentPid), false);
      assert.equal(isPidAlive(pids.childPid), false);
    }
  } finally {
    await srv.close();
  }
});
