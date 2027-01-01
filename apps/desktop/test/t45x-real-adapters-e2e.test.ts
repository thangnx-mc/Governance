import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { _electron as electron } from 'playwright-core';
import { AuditAndEvidenceStore } from '@governance/core';
import { createGovernanceMcpServer } from '@governance/mcp-server';
import { approveWorkspaceRoots } from '@governance/owner-cli';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

function initGitRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@governance.local'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Gov Test'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
}

function parseToolJson(res: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
  const first = res.content[0];
  assert.ok(first && first.type === 'text' && typeof first.text === 'string');
  return JSON.parse(first.text) as Record<string, unknown>;
}

async function startLoopbackOpenAiServer(): Promise<{
  baseUrl: string;
  requests: Array<{ model?: string; messages: Array<{ role: string; content: string }> }>;
  close: () => Promise<void>;
}> {
  const requests: Array<{ model?: string; messages: Array<{ role: string; content: string }> }> = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'qwen2.5-coder:7b' }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          model?: string;
          messages: Array<{ role: string; content: string }>;
        };
        requests.push(body);
        const alreadyWrote = body.messages.some((m) =>
          m.content.includes('[UNTRUSTED_TOOL_OUTPUT tool="write_file"]'),
        );

        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });

        if (!alreadyWrote) {
          const tcChunk = {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_t45x_1',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({
                          relativePath: 't45x-real-adapter.txt',
                          content: 'written-via-openai-compatible',
                        }),
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          };
          const doneChunk = {
            choices: [{ delta: {}, finish_reason: 'tool_calls' }],
          };
          res.write(`data: ${JSON.stringify(tcChunk)}\n\n`);
          res.write(`data: ${JSON.stringify(doneChunk)}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        const textChunk = {
          choices: [
            {
              delta: { content: 'Done via OpenAI-compatible loopback' },
              finish_reason: null,
            },
          ],
        };
        const stopChunk = {
          choices: [{ delta: {}, finish_reason: 'stop' }],
        };
        res.write(`data: ${JSON.stringify(textChunk)}\n\n`);
        res.write(`data: ${JSON.stringify(stopChunk)}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind loopback OpenAI mock server');
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

test('T45X-1: Without configured Executor adapter, fake is absent and Delegate Task / submit_work_request fail closed with NO_EXECUTOR_ADAPTER and zero evidence', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t45x-unconfigured-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const mcpDataDir = path.join(tempRoot, 'mcp-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'unconf-proj');
  fs.mkdirSync(projDir, { recursive: true });
  initGitRepo(projDir);

  approveWorkspaceRoots(
    {
      dataDir: mcpDataDir,
      workspaceId: 'ws-unconf',
      name: 'unconf-proj',
      rootPath: projDir,
      allowedReadRoots: ['README.md'],
      allowedDocRoots: [],
    },
    { stdinIsTty: true, stdoutIsTty: true },
  );

  const prevBridgeEnv = process.env.GOVERNANCE_BRIDGE_DIR;
  process.env.GOVERNANCE_BRIDGE_DIR = bridgeDir;

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: appDataDir,
      GOVERNANCE_PROJECTS_ROOT: projectsRoot,
      GOVERNANCE_BRIDGE_DIR: bridgeDir,
      GOVERNANCE_HEADLESS: '1',
    },
  });

  const mcp = createGovernanceMcpServer({ dataDir: mcpDataDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 't45x-unconf-client', version: '1.0.0' });
  await Promise.all([mcp.server.connect(serverTransport), client.connect(clientTransport)]);

  t.after(async () => {
    await client.close().catch(() => {});
    await mcp.close().catch(() => {});
    await app.close().catch(() => {});
    if (prevBridgeEnv === undefined) delete process.env.GOVERNANCE_BRIDGE_DIR;
    else process.env.GOVERNANCE_BRIDGE_DIR = prevBridgeEnv;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-unconf-proj"]', { timeout: 15_000 });

  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(bridgeDir, 'broker-app-bridge.json'))) break;
    await new Promise((r) => setTimeout(r, 150));
  }

  // 1. Verify openai-compatible, anthropic, antigravity-cli are registered, and fake is NOT
  const providersRes = await page.evaluate(() => window.governance.listRegisteredProviders());
  assert.equal(providersRes.ok, true);
  if (!providersRes.ok) throw new Error('expected providers');
  const ids = providersRes.providers.map((p) => p.adapterId);
  assert.ok(ids.includes('openai-compatible'), 'openai-compatible must be registered');
  assert.ok(ids.includes('anthropic'), 'anthropic must be registered');
  assert.ok(ids.includes('antigravity-cli'), 'antigravity-cli must be registered');
  assert.equal(ids.includes('fake'), false, 'fake adapter must NOT be registered in production');

  // 2. Delegate Task via UI/IPC without configured Executor -> NO_EXECUTOR_ADAPTER, no runs, no evidence
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected tree');
  const pid = tree.projects[0]!.projectId;
  const sess = await page.evaluate(
    (p: string) => window.governance.createRootSession({ projectId: p, title: 'Unconf Sess', role: 'ORCHESTRATOR' }),
    pid,
  );
  if (!sess.ok) throw new Error('expected session');

  const orchRes = await page.evaluate(
    ({ p, s }) => window.governance.orchestratorRunTask({ projectId: p, parentSessionId: s, goal: 'Should fail closed' }),
    { p: pid, s: sess.session.sessionId },
  );
  assert.equal(orchRes.ok, false);
  if (orchRes.ok) throw new Error('expected failure');
  assert.equal(orchRes.code, 'NO_EXECUTOR_ADAPTER');

  const runsAfter = await page.evaluate(() => window.governance.orchestratorListRuns());
  assert.equal(runsAfter.ok, true);
  if (runsAfter.ok) {
    assert.equal(runsAfter.runs.length, 0);
  }

  // 3. submit_work_request via MCP -> Owner approves dialog -> FAILED NO_EXECUTOR_ADAPTER, no evidence
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
  const workDispatch = parseToolJson(
    (await client.callTool({
      name: 'submit_work_request',
      arguments: {
        workspaceId: 'ws-unconf',
        title: 'Unconfigured executor work request',
        description: 'Should fail closed with NO_EXECUTOR_ADAPTER',
      },
    })) as { content: Array<{ type: string; text?: string }> },
  );
  assert.equal(workDispatch.status, 'QUEUED');
  const reqId = String(workDispatch.requestId);

  let finalStatus: Record<string, unknown> = {};
  for (let i = 0; i < 40; i++) {
    finalStatus = parseToolJson(
      (await client.callTool({
        name: 'get_execution_status',
        arguments: { requestId: reqId },
      })) as { content: Array<{ type: string; text?: string }> },
    );
    if (finalStatus.status === 'FAILED' || finalStatus.status === 'COMPLETED') break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(finalStatus.status, 'FAILED');
  assert.equal(finalStatus.error, 'NO_EXECUTOR_ADAPTER');
  assert.equal(finalStatus.evidenceId, null);

  const evidenceDir = path.join(appDataDir, 'evidence');
  const evidenceFiles = fs.existsSync(evidenceDir) ? fs.readdirSync(evidenceDir) : [];
  assert.equal(evidenceFiles.length, 0, 'No evidence must be created when NO_EXECUTOR_ADAPTER');
});

test('T45X-2: Real Electron App + loopback OpenAI-compatible mock server executes Delegate Task (with native merge) and submit_work_request end-to-end', async (t) => {
  const mockLlm = await startLoopbackOpenAiServer();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t45x-e2e-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const mcpDataDir = path.join(tempRoot, 'mcp-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'real-llm-proj');
  fs.mkdirSync(projDir, { recursive: true });
  initGitRepo(projDir);

  approveWorkspaceRoots(
    {
      dataDir: mcpDataDir,
      workspaceId: 'ws-t45x',
      name: 'real-llm-proj',
      rootPath: projDir,
      allowedReadRoots: ['README.md', 't45x-real-adapter.txt'],
      allowedDocRoots: [],
    },
    { stdinIsTty: true, stdoutIsTty: true },
  );

  const prevBridgeEnv = process.env.GOVERNANCE_BRIDGE_DIR;
  process.env.GOVERNANCE_BRIDGE_DIR = bridgeDir;

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: appDataDir,
      GOVERNANCE_PROJECTS_ROOT: projectsRoot,
      GOVERNANCE_BRIDGE_DIR: bridgeDir,
      GOVERNANCE_HEADLESS: '1',
    },
  });

  const mcp = createGovernanceMcpServer({ dataDir: mcpDataDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 't45x-e2e-client', version: '1.0.0' });
  await Promise.all([mcp.server.connect(serverTransport), client.connect(clientTransport)]);

  t.after(async () => {
    await client.close().catch(() => {});
    await mcp.close().catch(() => {});
    await app.close().catch(() => {});
    await mockLlm.close().catch(() => {});
    if (prevBridgeEnv === undefined) delete process.env.GOVERNANCE_BRIDGE_DIR;
    else process.env.GOVERNANCE_BRIDGE_DIR = prevBridgeEnv;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-real-llm-proj"]', { timeout: 15_000 });
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(bridgeDir, 'broker-app-bridge.json'))) break;
    await new Promise((r) => setTimeout(r, 150));
  }

  // Configure openai-compatible via Settings UI (baseUrl + model + executor binding) and save Anthropic DPAPI key
  await page.click('[data-testid="open-settings-btn"]');
  await page.waitForSelector('[data-testid="settings-panel"]', { timeout: 10_000 });
  await page.selectOption('[data-testid="settings-executor-select"]', 'openai-compatible');
  await page.fill('[data-testid="settings-openai-baseurl-input"]', mockLlm.baseUrl);
  await page.fill('[data-testid="settings-openai-model-input"]', 'qwen2.5-coder:7b');
  await page.click('[data-testid="save-provider-config-btn"]');
  await page.waitForSelector('[data-testid="provider-config-msg"]', { timeout: 10_000 });

  await page.selectOption('[data-testid="secret-provider-select"]', 'anthropic');
  await page.fill('[data-testid="secret-apikey-input"]', 'sk-ant-test-t45x-secret');
  await page.click('[data-testid="save-secret-btn"]');
  await page.waitForSelector('[data-testid="secret-status-msg"]', { timeout: 10_000 });

  // Close settings panel
  await page.click('[data-testid="open-settings-btn"]');

  // 1. Delegate Task via UI -> hits loopback OpenAI-compatible server -> worktree diff -> native approve merge
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected tree');
  const pid = tree.projects[0]!.projectId;
  const sess = await page.evaluate(
    (p: string) => window.governance.createRootSession({ projectId: p, title: 'T45X Orch', role: 'ORCHESTRATOR' }),
    pid,
  );
  if (!sess.ok) throw new Error('expected session');
  await page.reload();
  await page.waitForSelector(`[data-testid="session-item-${sess.session.sessionId}"]`, { timeout: 15_000 });
  await page.click(`[data-testid="session-item-${sess.session.sessionId}"]`);

  await page.click('[data-testid="toggle-right-panel-btn"]');
  await page.fill('[data-testid="orchestrator-goal-input"]', 'Write t45x-real-adapter.txt via OpenAI-compatible');
  await page.click('[data-testid="delegate-task-btn"]');

  await page.waitForSelector('[data-testid="approve-merge-btn"]', { timeout: 20_000 });
  const diffPreview = await page.textContent('[data-testid="merge-diff-preview"]');
  assert.match(diffPreview ?? '', /written-via-openai-compatible/);
  assert.equal(fs.existsSync(path.join(projDir, 't45x-real-adapter.txt')), false);

  await page.click('[data-testid="approve-merge-btn"]');
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(projDir, 't45x-real-adapter.txt'))) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(fs.readFileSync(path.join(projDir, 't45x-real-adapter.txt'), 'utf8'), 'written-via-openai-compatible');
  assert.ok(
    mockLlm.requests.some((r) => r.model === 'qwen2.5-coder:7b'),
    'Loopback OpenAI-compatible server must receive configured model name',
  );

  // Remove merged file so submit_work_request writes it fresh
  fs.unlinkSync(path.join(projDir, 't45x-real-adapter.txt'));

  // 2. submit_work_request via real MCP Server -> hits loopback OpenAI-compatible server -> COMPLETED + VERIFIED
  const workDispatch = parseToolJson(
    (await client.callTool({
      name: 'submit_work_request',
      arguments: {
        workspaceId: 'ws-t45x',
        title: 'Write file via OpenAI-compatible',
        description: 'Execute using configured loopback OpenAI-compatible adapter',
      },
    })) as { content: Array<{ type: string; text?: string }> },
  );
  assert.equal(workDispatch.status, 'QUEUED');
  const workReqId = String(workDispatch.requestId);

  let workStatus: Record<string, unknown> = {};
  for (let i = 0; i < 40; i++) {
    workStatus = parseToolJson(
      (await client.callTool({
        name: 'get_execution_status',
        arguments: { requestId: workReqId },
      })) as { content: Array<{ type: string; text?: string }> },
    );
    if (workStatus.status === 'COMPLETED' || workStatus.status === 'FAILED') break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(workStatus.status, 'COMPLETED');
  assert.equal(typeof workStatus.evidenceId, 'string');
  assert.equal(fs.readFileSync(path.join(projDir, 't45x-real-adapter.txt'), 'utf8'), 'written-via-openai-compatible');

  const appAudit = new AuditAndEvidenceStore(appDataDir);
  const ev = appAudit.getEvidence(String(workStatus.evidenceId));
  assert.ok(ev && ev.integrityStatus === 'VERIFIED');
});
