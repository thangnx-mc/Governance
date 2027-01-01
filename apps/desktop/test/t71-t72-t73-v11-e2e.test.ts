import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

function initGitRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@governance.local'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Gov Test'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# V1.1 Demo Project\nLine 2\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
}

async function startOpenAiMockServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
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
        const isChatPrompt = body.messages.some(
          (m) => typeof m.content === 'string' && m.content.includes('Kiểm tra liên kết tệp'),
        );
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (isChatPrompt) {
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: { content: 'Hãy xem `README.md:2` trong dự án.' }, finish_reason: null }],
            })}\n\n`,
          );
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        const alreadyWrote = body.messages.some((m) =>
          m.content.includes('[UNTRUSTED_TOOL_OUTPUT tool="write_file"]'),
        );
        const wantsP2 = body.messages.some((m) => m.content.includes('Create p2.txt'));
        if (!alreadyWrote) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: wantsP2 ? 'call_p2' : 'call_p1',
                        function: {
                          name: 'write_file',
                          arguments: JSON.stringify({
                            relativePath: wantsP2 ? 'p2.txt' : 'p1.txt',
                            content: wantsP2 ? 'parallel-2' : 'parallel-1',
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
            choices: [{ delta: { content: 'Parallel executor done' }, finish_reason: null }],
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
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind OpenAI mock server');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

async function startLoopbackMcpServer(): Promise<{ endpointUrl: string; close: () => Promise<void> }> {
  const httpServer = http.createServer(async (req, res) => {
    if (req.url !== '/mcp') {
      res.writeHead(404);
      res.end();
      return;
    }
    const mcp = new McpServer({ name: 'test-mcp-provider', version: '1.0.0' });
    mcp.tool('ask', { prompt: z.string() }, async ({ prompt }) => ({
      content: [{ type: 'text', text: `[MCP_ADVISORY] Nhận được: ${prompt}` }],
    }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
    res.on('close', () => {
      void transport.close();
      void mcp.close();
    });
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind MCP server');
  return {
    endpointUrl: `http://127.0.0.1:${addr.port}/mcp`,
    close: () =>
      new Promise<void>((resolve) => {
        httpServer.closeAllConnections?.();
        httpServer.close(() => resolve());
      }),
  };
}

test('V1.1 (T70 polish, T71 file links, T72 parallel executors, T73 MCP client adapter)', async (t) => {
  const mockLlm = await startOpenAiMockServer();
  const mockMcp = await startLoopbackMcpServer();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-v11-e2e-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const mcpDataDir = path.join(tempRoot, 'mcp-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'v11-proj');
  fs.mkdirSync(projDir, { recursive: true });
  initGitRepo(projDir);

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: appDataDir,
      GOVERNANCE_MCP_DATA_DIR: mcpDataDir,
      GOVERNANCE_BRIDGE_DIR: bridgeDir,
      GOVERNANCE_HEADLESS: '0',
    },
  });

  t.after(async () => {
    await app.close().catch(() => {});
    await mockLlm.close().catch(() => {});
    await mockMcp.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }, pickedRoot: string) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [pickedRoot] })) as typeof dialog.showOpenDialog;
  }, projectsRoot);

  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });

  // T70 polish: verify Electron default menu bar is removed, and Copy/Paste works in inputs
  const hasMenu = await app.evaluate(({ BrowserWindow, Menu }) => {
    const win = BrowserWindow.getAllWindows()[0];
    return Boolean(Menu.getApplicationMenu() !== null || (win && win.isMenuBarVisible()));
  });
  assert.equal(hasMenu, false);

  await page.waitForSelector('[data-testid="empty-pick-projects-root-btn"]');
  await page.click('[data-testid="empty-pick-projects-root-btn"]');
  await page.waitForSelector('[data-testid="project-branch-v11-proj"]');

  // T70 polish: verify icon buttons have aria-label and right panel starts closed
  const themeBtnAria = await page.getAttribute('[data-testid="theme-toggle-btn"]', 'aria-label');
  assert.ok(themeBtnAria && themeBtnAria.length > 0);
  assert.equal(await page.locator('[data-testid="right-inspector-panel"]').count(), 0);

  // Configure OpenAI-compatible (chat + executor) & MCP Client (chat-only) in Settings
  await page.click('[data-testid="open-settings-btn"]');
  await page.waitForSelector('[data-testid="settings-panel"]');
  await page.fill('[data-testid="settings-openai-baseurl-input"]', mockLlm.baseUrl);
  await page.fill('[data-testid="settings-openai-model-input"]', 'qwen2.5-coder:7b');
  await page.fill('[data-testid="settings-mcp-baseurl-input"]', mockMcp.endpointUrl);
  await page.fill('[data-testid="settings-mcp-tool-input"]', 'ask');
  await page.selectOption('[data-testid="settings-executor-select"]', 'openai-compatible');
  await page.click('[data-testid="save-provider-config-btn"]');
  await page.waitForSelector('[data-testid="provider-config-msg"]');
  await page.selectOption('[data-testid="settings-provider-select"]', 'openai-compatible');

  // T73: verify mcp-client cannot be bound as EXECUTOR
  const mcpExecutorReject = await page.evaluate(() =>
    window.governance.updateGlobalSettings({
      roleBindings: { ORCHESTRATOR: 'antigravity-cli', EXECUTOR: 'mcp-client' },
    }),
  );
  assert.equal(mcpExecutorReject.ok, false);
  if (!mcpExecutorReject.ok) assert.equal(mcpExecutorReject.code, 'INVALID_PROVIDER_MODEL_PAIR');

  // T73: health check for mcp-client returns READY
  await page.selectOption('[data-testid="test-provider-select"]', 'mcp-client');
  await page.click('[data-testid="test-provider-health-btn"]');
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="provider-health-result"]')?.textContent ?? '').includes('[READY]'),
    undefined,
    { timeout: 10_000 },
  );

  // Back to workspace -> create session
  await page.click('[data-testid="nav-workspace"]');
  await page.click('[data-testid="new-chat-btn"]');
  await page.waitForSelector('[data-testid="chat-panel"]');

  // T70 polish: reset permission button is hidden on default, chat-stop-btn hidden when idle
  assert.equal(await page.locator('[data-testid="reset-session-permission-btn"]').count(), 0);
  assert.equal(await page.locator('[data-testid="chat-stop-btn"]').count(), 0);

  // Verify Ctrl+A / Ctrl+C / Ctrl+V works inside chat-input even with menu bar hidden
  await page.fill('[data-testid="chat-input"]', 'Kiểm tra liên kết tệp');
  await page.focus('[data-testid="chat-input"]');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  await page.fill('[data-testid="chat-input"]', '');
  await page.keyboard.press('Control+v');
  assert.equal(await page.inputValue('[data-testid="chat-input"]'), 'Kiểm tra liên kết tệp');

  await page.click('[data-testid="chat-send-btn"]');
  await page.waitForSelector('[data-testid="chat-msg-assistant"][data-status="COMPLETED"]', { timeout: 15_000 });

  // T71: click file reference `README.md:2` -> right panel auto-opens on Files tab and reads README.md
  await page.waitForSelector('[data-testid="md-file-link"]');
  await page.click('[data-testid="md-file-link"]');
  await page.waitForSelector('[data-testid="file-inspector-panel"]', { timeout: 10_000 });
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="file-preview"]')?.textContent ?? '').includes('V1.1 Demo Project'),
    undefined,
    { timeout: 10_000 },
  );
  assert.ok((await page.textContent('[data-testid="inspector-active-file"]'))?.includes('README.md:2'));

  // T72: delegate 2 parallel tasks from UI -> 2 isolated worktree merges -> approve both -> both files on main
  await page.click('[data-testid="right-tab-agent"]');
  await page.click('[data-testid="toggle-parallel-mode-btn"]');
  await page.fill('[data-testid="parallel-goals-input"]', 'Create p1.txt\nCreate p2.txt');
  await page.click('[data-testid="delegate-parallel-btn"]');

  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="approve-merge-btn"]').length === 2,
    undefined,
    { timeout: 25_000 },
  );
  await page.click('[data-testid="approve-merge-btn"]');
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="approve-merge-btn"]').length === 1,
    undefined,
    { timeout: 15_000 },
  );
  await page.click('[data-testid="approve-merge-btn"]');
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="approve-merge-btn"]').length === 0,
    undefined,
    { timeout: 15_000 },
  );

  assert.equal(fs.readFileSync(path.join(projDir, 'p1.txt'), 'utf8'), 'parallel-1');
  assert.equal(fs.readFileSync(path.join(projDir, 'p2.txt'), 'utf8'), 'parallel-2');

  // T73: switch chat provider to mcp-client and send a message -> receives [MCP_ADVISORY] response
  await page.click('[data-testid="open-settings-btn"]');
  await page.selectOption('[data-testid="settings-provider-select"]', 'mcp-client');
  await page.click('[data-testid="nav-workspace"]');
  await page.fill('[data-testid="chat-input"]', 'Xin chào từ MCP');
  await page.click('[data-testid="chat-send-btn"]');
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('[data-testid="chat-msg-assistant"][data-status="COMPLETED"]')).some((el) =>
        (el.textContent ?? '').includes('[MCP_ADVISORY]'),
      ),
    undefined,
    { timeout: 15_000 },
  );
});
