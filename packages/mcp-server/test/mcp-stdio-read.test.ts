import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { GovernanceCoreHost } from '@governance/core';
import { approveWorkspaceRoots } from '@governance/owner-cli';
import { createIsolatedTestDir } from '../../core/test/test-workspace.ts';

function parseToolJson<T>(res: { content: Array<{ type: string; text?: string }>; isError?: boolean }): T {
  const text = res.content[0]?.text ?? '{}';
  return JSON.parse(text) as T;
}

test('T11: MCP stdio server exposes 6 read tools, enforces 128 KB bound, blocks traversal/junction/.env, and redacts secrets', async (t) => {
  const dir = createIsolatedTestDir(t, 't11-mcp-stdio');
  const dataDir = path.join(dir, 'data');
  const wsRoot = path.join(dir, 'repo');
  const outsideDir = path.join(dir, 'outside');
  fs.mkdirSync(path.join(wsRoot, 'docs'), { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'OUTSIDE_SECRET');

  // Initialize a real git repo in wsRoot for inspect_git_state
  execFileSync('git', ['init', '-b', 'main'], { cwd: wsRoot, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: wsRoot, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: wsRoot, windowsHide: true });

  fs.writeFileSync(path.join(wsRoot, 'docs', 'guide.md'), '# Guide\napiKey: sk-test-secret-1234567890abcdef\n');
  fs.writeFileSync(path.join(wsRoot, 'docs', 'big.txt'), 'A'.repeat(150 * 1024));
  fs.writeFileSync(path.join(wsRoot, '.env'), 'OPENAI_API_KEY=sk-should-never-read-1234567890');
  try {
    fs.symlinkSync(outsideDir, path.join(wsRoot, 'docs', 'escape-junction'), 'junction');
  } catch { /* ignore if junction creation restricted */ }

  execFileSync('git', ['add', 'docs/guide.md'], { cwd: wsRoot, windowsHide: true });
  execFileSync('git', ['commit', '-m', 'init docs'], { cwd: wsRoot, windowsHide: true });

  // Owner approves workspace via TTY
  approveWorkspaceRoots(
    {
      dataDir,
      workspaceId: 'ws-1',
      name: 'TestRepo',
      rootPath: wsRoot,
      allowedReadRoots: ['docs'],
      allowedDocRoots: ['docs'],
    },
    { stdinIsTty: true, stdoutIsTty: true },
  );

  // Persist an evidence record before starting MCP server
  const seedHost = new GovernanceCoreHost(dataDir);
  seedHost.auditEvidence.writeEvidence({
    evidenceId: 'ev_t11_sample',
    producedByRole: 'EXECUTOR',
    executionPath: 'CORE_LOCAL',
    sessionId: null,
    correlationId: 'corr-t11',
    integrityStatus: 'VERIFIED',
    payload: { token: 'sk-evidence-secret-1234567890abcdef' },
  });
  seedHost.shutdown();

  const stdioEntry = path.resolve('packages/mcp-server/dist/stdio.js');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [stdioEntry, '--data-dir', dataDir],
  });
  const client = new Client({ name: 't11-test-client', version: '0.1.0' });
  await client.connect(transport);
  try {
    const toolsList = await client.listTools();
    const names = toolsList.tools.map((x) => x.name);
    for (const expected of [
      'get_evidence',
      'inspect_git_state',
      'list_project_docs',
      'list_workspaces',
      'read_project_file',
      'search_project_docs',
    ]) {
      assert.ok(names.includes(expected), `Missing read tool: ${expected}`);
    }

    // 1. list_workspaces
    const wsRes = parseToolJson<{ ok: boolean; workspaces: Array<{ workspaceId: string }> }>(
      (await client.callTool({ name: 'list_workspaces', arguments: {} })) as never,
    );
    assert.equal(wsRes.ok, true);
    assert.equal(wsRes.workspaces.length, 1);
    assert.equal(wsRes.workspaces[0].workspaceId, 'ws-1');

    // 2. list_project_docs excludes .env and junction
    const docsRes = parseToolJson<{ ok: boolean; files: string[] }>(
      (await client.callTool({ name: 'list_project_docs', arguments: { workspaceId: 'ws-1' } })) as never,
    );
    assert.equal(docsRes.ok, true);
    assert.ok(docsRes.files.includes('docs/guide.md'));
    assert.ok(docsRes.files.includes('docs/big.txt'));
    assert.equal(docsRes.files.some((f) => f.includes('.env') || f.includes('escape-junction')), false);

    // 3. read_project_file redacts secrets and bounds to 128 KB
    const guideRes = parseToolJson<{ ok: boolean; fileText: string; truncated: boolean }>(
      (await client.callTool({
        name: 'read_project_file',
        arguments: { workspaceId: 'ws-1', filePath: 'docs/guide.md' },
      })) as never,
    );
    assert.equal(guideRes.ok, true);
    assert.equal(guideRes.truncated, false);
    assert.equal('content' in guideRes, false);
    assert.equal(guideRes.fileText.includes('sk-test-secret'), false);
    assert.match(guideRes.fileText, /\[REDACTED_API_KEY\]/);

    const bigRes = parseToolJson<{ ok: boolean; sizeBytes: number; truncated: boolean; fileText: string }>(
      (await client.callTool({
        name: 'read_project_file',
        arguments: { workspaceId: 'ws-1', filePath: 'docs/big.txt' },
      })) as never,
    );
    assert.equal(bigRes.ok, true);
    assert.equal(bigRes.sizeBytes, 150 * 1024);
    assert.equal(bigRes.truncated, true);
    assert.equal(Buffer.byteLength(bigRes.fileText, 'utf8'), 128 * 1024);

    // 4. Traversal, .env, and junction blocked
    for (const badPath of ['../outside/secret.txt', '.env', 'docs/escape-junction/secret.txt']) {
      const badRes = (await client.callTool({
        name: 'read_project_file',
        arguments: { workspaceId: 'ws-1', filePath: badPath },
      })) as { isError?: boolean; content: Array<{ text?: string }> };
      assert.equal(badRes.isError, true, `Expected ${badPath} to fail closed`);
    }

    // 5. search_project_docs
    const searchRes = parseToolJson<{ ok: boolean; matches: Array<{ path: string; line: number; text: string }> }>(
      (await client.callTool({
        name: 'search_project_docs',
        arguments: { workspaceId: 'ws-1', query: 'Guide' },
      })) as never,
    );
    assert.equal(searchRes.ok, true);
    assert.equal(searchRes.matches.length, 1);
    assert.equal(searchRes.matches[0].path, 'docs/guide.md');

    // 6. inspect_git_state
    const gitRes = parseToolJson<{ ok: boolean; branch: string; headSha: string }>(
      (await client.callTool({ name: 'inspect_git_state', arguments: { workspaceId: 'ws-1' } })) as never,
    );
    assert.equal(gitRes.ok, true);
    assert.equal(gitRes.branch, 'main');
    assert.match(gitRes.headSha, /^[0-9a-f]{40}$/);

    // 7. get_evidence
    const evRes = parseToolJson<{ ok: boolean; evidence: { evidenceId: string; payload: { token: string } } }>(
      (await client.callTool({ name: 'get_evidence', arguments: { evidenceId: 'ev_t11_sample' } })) as never,
    );
    assert.equal(evRes.ok, true);
    assert.equal(evRes.evidence.evidenceId, 'ev_t11_sample');
    assert.equal(evRes.evidence.payload.token, '[REDACTED_API_KEY]');
  } finally {
    await client.close();
  }
});
