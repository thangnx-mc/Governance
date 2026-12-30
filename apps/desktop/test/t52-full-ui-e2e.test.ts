import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';
import { loadAllVerifiedWorkspaceApprovals } from '@governance/owner-cli/loader';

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

async function startLoopbackOpenAiServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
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
          messages: Array<{ role: string; content: string }>;
        };
        const alreadyWrote = body.messages.some((m) =>
          m.content.includes('[UNTRUSTED_TOOL_OUTPUT tool="write_file"]'),
        );
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (!alreadyWrote) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_t52_1',
                        function: {
                          name: 'write_file',
                          arguments: JSON.stringify({
                            relativePath: 't52-ui.txt',
                            content: 't52-daily-ui-verified',
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            })}\n\n`,
          );
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: 'T52 task completed cleanly' }, finish_reason: null }],
          })}\n\n`,
        );
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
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
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock server');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

test('T52: Complete daily-use Vietnamese UI E2E (Projects, MCP/Tunnel Connections, Model Health, Work/Evidence, Logs) + screenshots', async (t) => {
  const mockLlm = await startLoopbackOpenAiServer();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t52-ui-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const mcpDataDir = path.join(tempRoot, 'mcp-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'daily-proj');
  fs.mkdirSync(projDir, { recursive: true });
  initGitRepo(projDir);

  // Create fake cloudflared script for deterministic Tunnel UI testing
  const fakeCloudflared = path.join(tempRoot, 'fake-cloudflared.mjs');
  fs.writeFileSync(
    fakeCloudflared,
    `console.error('https://t52-daily-demo.trycloudflare.com'); setInterval(() => {}, 1000);\n`,
    'utf8',
  );

  const screenshotsDir = path.resolve('reports/screenshots');
  fs.mkdirSync(screenshotsDir, { recursive: true });

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: appDataDir,
      GOVERNANCE_MCP_DATA_DIR: mcpDataDir,
      GOVERNANCE_BRIDGE_DIR: bridgeDir,
      GOVERNANCE_CLOUDFLARED_BIN: fakeCloudflared,
      GOVERNANCE_HEADLESS: '0',
    },
  });

  t.after(async () => {
    await app.close().catch(() => {});
    await mockLlm.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }, pickedRoot: string) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [pickedRoot] })) as typeof dialog.showOpenDialog;
  }, projectsRoot);

  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.waitForSelector('[data-testid="workspace-empty-state"]', { timeout: 15_000 });

  // 1. Projects tab: Pick Projects Root via native dialog -> Approve MCP -> Verify signed file -> Revoke MCP
  await page.click('[data-testid="nav-projects"]');
  await page.waitForSelector('[data-testid="projects-panel"]', { timeout: 10_000 });
  await page.click('[data-testid="pick-projects-root-btn"]');
  await page.waitForSelector('[data-testid="projects-row-daily-proj"]', { timeout: 10_000 });

  await page.click('[data-testid="approve-mcp-btn-daily-proj"]');
  await page.waitForSelector('[data-testid="revoke-mcp-btn-daily-proj"]', { timeout: 10_000 });
  const approvedList = loadAllVerifiedWorkspaceApprovals(mcpDataDir);
  assert.equal(approvedList.length, 1);

  await page.screenshot({ path: path.join(screenshotsDir, 't52-02-projects.png') });

  await page.click('[data-testid="revoke-mcp-btn-daily-proj"]');
  await page.waitForSelector('[data-testid="approve-mcp-btn-daily-proj"]', { timeout: 10_000 });
  assert.equal(loadAllVerifiedWorkspaceApprovals(mcpDataDir).length, 0);

  // 2. Connections tab: Start MCP + Start Tunnel -> URL shown -> Create Pairing Code -> Register OAuth Client -> Revoke Client -> Stop
  await page.click('[data-testid="nav-connections"]');
  await page.waitForSelector('[data-testid="connections-panel"]', { timeout: 10_000 });

  // Start Tunnel (auto-starts MCP Server on 3871 if free, or start MCP on ephemeral port first)
  const startMcpRes = await page.evaluate(() => window.governance.connectionStartMcp({ port: 0 }));
  assert.equal(startMcpRes.ok, true);
  await page.click('[data-testid="toggle-tunnel-btn"]');
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="mcp-url-display"]')?.textContent ?? '').includes('https://t52-daily-demo.trycloudflare.com/mcp'),
    undefined,
    { timeout: 15_000 },
  );

  await page.click('[data-testid="create-pairing-code-btn"]');
  await page.waitForSelector('[data-testid="pairing-code-display"]', { timeout: 10_000 });

  // Register an OAuth client against the running MCP HTTP server's bindUrl
  const connStatus = await page.evaluate(() => window.governance.connectionGetStatus());
  assert.equal(connStatus.ok, true);
  if (!connStatus.ok || !connStatus.bindUrl) throw new Error('expected bindUrl');
  const regResp = await fetch(`${connStatus.bindUrl}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'ChatGPT Web T52',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    }),
  });
  assert.equal(regResp.status, 201);
  const regJson = (await regResp.json()) as { client_id: string };

  await page.click('[data-testid="refresh-connection-btn"]');
  await page.waitForSelector('[data-testid="oauth-client-row"]', { timeout: 10_000 });
  await page.screenshot({ path: path.join(screenshotsDir, 't52-03-connections.png') });

  await page.click(`[data-testid="revoke-client-btn-${regJson.client_id}"]`);
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="oauth-client-row"]').length === 0,
    undefined,
    { timeout: 10_000 },
  );

  await page.click('[data-testid="toggle-tunnel-btn"]');
  await page.click('[data-testid="toggle-mcp-btn"]');
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="mcp-url-display"]')?.textContent ?? '').includes('Chưa bật'),
    undefined,
    { timeout: 10_000 },
  );

  // 3. Settings & Model Connection Test tab
  await page.click('[data-testid="open-settings-btn"]');
  await page.waitForSelector('[data-testid="settings-panel"]', { timeout: 10_000 });
  await page.selectOption('[data-testid="settings-executor-select"]', 'openai-compatible');
  await page.fill('[data-testid="settings-openai-baseurl-input"]', mockLlm.baseUrl);
  await page.fill('[data-testid="settings-openai-model-input"]', 'qwen2.5-coder:7b');
  await page.click('[data-testid="save-provider-config-btn"]');
  await page.waitForSelector('[data-testid="provider-config-msg"]', { timeout: 10_000 });

  await page.selectOption('[data-testid="test-provider-select"]', 'openai-compatible');
  await page.click('[data-testid="test-provider-health-btn"]');
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="provider-health-result"]')?.textContent ?? '').includes('[READY]'),
    undefined,
    { timeout: 10_000 },
  );
  await page.screenshot({ path: path.join(screenshotsDir, 't52-04-settings-models.png') });

  // 4. Create session via UI "+ Phiên mới" -> Delegate Task -> Merge -> Workspace screenshot
  await page.click('[data-testid="new-session-btn-daily-proj"]');
  await page.waitForSelector('[data-testid="chat-panel"]', { timeout: 10_000 });
  await page.fill('[data-testid="orchestrator-goal-input"]', 'Create t52-ui.txt');
  await page.click('[data-testid="delegate-task-btn"]');
  await page.waitForSelector('[data-testid="approve-merge-btn"]', { timeout: 20_000 });
  await page.screenshot({ path: path.join(screenshotsDir, 't52-01-workspace.png') });

  await page.click('[data-testid="approve-merge-btn"]');
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(projDir, 't52-ui.txt'))) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(fs.readFileSync(path.join(projDir, 't52-ui.txt'), 'utf8'), 't52-daily-ui-verified');

  // 5. Work & Evidence tab + always-visible Kill Switch
  await page.click('[data-testid="nav-work"]');
  await page.waitForSelector('[data-testid="work-panel"]', { timeout: 10_000 });
  await page.waitForSelector('[data-testid="evidence-row"]', { timeout: 10_000 });
  assert.equal(await page.locator('[data-testid="kill-switch-btn"]').isVisible(), true);
  await page.screenshot({ path: path.join(screenshotsDir, 't52-05-work-evidence.png') });

  // 6. Logs tab
  await page.click('[data-testid="open-logs-btn"]');
  await page.waitForSelector('[data-testid="event-log-panel"]', { timeout: 10_000 });
  await page.screenshot({ path: path.join(screenshotsDir, 't52-06-logs.png') });
});
