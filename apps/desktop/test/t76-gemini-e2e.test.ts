import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

test('T76-4: E2E Google Gemini preset fetches models, chats, and executes write_file via loopback /v1beta/openai', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t76-e2e-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const mcpDataDir = path.join(tempRoot, 'mcp-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'gemini-proj');
  fs.mkdirSync(projDir, { recursive: true });
  execFileSync('git', ['init'], { cwd: projDir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: projDir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: projDir });
  fs.writeFileSync(path.join(projDir, 'README.md'), '# Gemini E2E\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: projDir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: projDir });

  const requestedUrls: string[] = [];
  let failNextWith401 = false;

  const mockGeminiServer = http.createServer(async (req, res) => {
    requestedUrls.push(`${req.method} ${req.url}`);
    if (req.url === '/v1beta/openai/models' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { id: 'models/gemini-2.5-flash' },
            { id: 'models/gemini-2.5-pro' },
          ],
        }),
      );
      return;
    }

    if (req.url === '/v1beta/openai/chat/completions' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const bodyStr = Buffer.concat(chunks).toString('utf8');

      if (failNextWith401) {
        failNextWith401 = false;
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'API key not valid' } }));
        return;
      }

      const parsed = JSON.parse(bodyStr) as { messages?: Array<{ role: string; content: string }>; tools?: unknown[] };
      const hasTools = Array.isArray(parsed.tools) && parsed.tools.length > 0;
      const alreadyWrote = (parsed.messages ?? []).some((m) => m.content.includes('[UNTRUSTED_TOOL_OUTPUT tool="write_file"]'));

      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (hasTools && !alreadyWrote) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_gem_1',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({
                          relativePath: 'gemini-note.txt',
                          content: 'hello from gemini executor',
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
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: 'tool_calls' }],
            usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
          })}\n\n`,
        );
      } else {
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: 'Phản hồi thật từ Gemini giả lập.' }, finish_reason: null }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 15, completion_tokens: 8, total_tokens: 23 },
          })}\n\n`,
        );
      }
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockGeminiServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (mockGeminiServer.address() as { port: number }).port;
  const geminiBaseUrl = `http://127.0.0.1:${port}/v1beta/openai`;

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
    await new Promise<void>((resolve) => mockGeminiServer.close(() => resolve()));
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }, pickedRoot: string) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [pickedRoot] })) as typeof dialog.showOpenDialog;
  }, projectsRoot);

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="empty-pick-projects-root-btn"]');
  await page.click('[data-testid="empty-pick-projects-root-btn"]');
  await page.waitForSelector('[data-testid="project-branch-gemini-proj"]');

  // 1. Configure Gemini in Settings
  await page.click('[data-testid="open-settings-btn"]');
  await page.waitForSelector('[data-testid="settings-gemini-baseurl-input"]');
  await page.fill('[data-testid="settings-gemini-baseurl-input"]', geminiBaseUrl);
  await page.selectOption('[data-testid="settings-provider-select"]', 'gemini');
  await page.selectOption('[data-testid="settings-executor-select"]', 'gemini');
  await page.click('[data-testid="save-provider-config-btn"]');
  await page.waitForSelector('[data-testid="provider-config-msg"]');

  // 2. Fetch models list from /v1beta/openai/models
  await page.click('[data-testid="fetch-gemini-models-btn"]');
  await page.waitForSelector('[data-testid="settings-gemini-model-select"]');
  const fetchedOptions = await page.locator('[data-testid="settings-gemini-model-select"] option').allTextContents();
  assert.deepEqual(fetchedOptions, ['gemini-2.5-flash', 'gemini-2.5-pro']);
  await page.selectOption('[data-testid="settings-gemini-model-select"]', 'gemini-2.5-pro');
  await page.click('[data-testid="save-provider-config-btn"]');

  // Verify no double /v1 was requested
  assert.ok(requestedUrls.includes('GET /v1beta/openai/models'));
  assert.ok(!requestedUrls.some((u) => u.includes('/v1/models')));

  // 3. Create session & chat with Gemini
  await page.click('[data-testid="nav-workspace"]');
  await page.click('[data-testid="new-session-btn-gemini-proj"]');
  await page.waitForSelector('[data-testid="chat-input"]');
  await page.fill('[data-testid="chat-input"]', 'Chào Gemini');
  await page.click('[data-testid="chat-send-btn"]');
  await page.waitForFunction(() => {
    const msgs = document.querySelectorAll('[data-testid="chat-msg-assistant"]');
    const last = msgs[msgs.length - 1];
    return last && last.getAttribute('data-status') === 'COMPLETED';
  });
  const replyText = await page.locator('[data-testid="chat-msg-assistant"]').last().innerText();
  assert.match(replyText, /Phản hồi thật từ Gemini giả lập/);

  // 4. Verify Vietnamese 401 message in chat
  failNextWith401 = true;
  await page.fill('[data-testid="chat-input"]', 'Test 401');
  await page.click('[data-testid="chat-send-btn"]');
  await page.waitForFunction(() => {
    const msgs = document.querySelectorAll('[data-testid="chat-msg-assistant"]');
    const last = msgs[msgs.length - 1];
    return last && last.getAttribute('data-status') === 'ERROR';
  });
  const errText = await page.locator('[data-testid="chat-msg-assistant"]').last().innerText();
  assert.match(errText, /API key không hợp lệ/);

  // 5. Execute worktree task via Gemini Executor
  await page.click('[data-testid="toggle-right-panel-btn"]');
  await page.waitForSelector('[data-testid="orchestrator-goal-input"]');
  await page.fill('[data-testid="orchestrator-goal-input"]', 'Write gemini-note.txt');
  await page.click('[data-testid="delegate-task-btn"]');
  await page.waitForSelector('[data-testid="approve-merge-btn"]', { timeout: 20_000 });
  await page.click('[data-testid="approve-merge-btn"]');
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="approve-merge-btn"]'),
    { timeout: 15_000 },
  );
  assert.equal(fs.readFileSync(path.join(projDir, 'gemini-note.txt'), 'utf8'), 'hello from gemini executor');
});
