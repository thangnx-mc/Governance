import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

test('T77: Composer status bar, unknown context limit, near-limit compaction, and Usage screen E2E', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t77-e2e-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const mcpDataDir = path.join(tempRoot, 'mcp-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'usage-proj');
  fs.mkdirSync(projDir, { recursive: true });

  let turnIndex = 0;
  const mockServer = http.createServer(async (req, res) => {
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      turnIndex += 1;
      for await (const _chunk of req) {
        // drain
      }
      if (turnIndex === 3) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Simulated backend failure' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: `Trả lời lượt ${turnIndex}. ` + 'Nội dung mẫu '.repeat(12) }, finish_reason: null }],
        })}\n\n`,
      );
      if (turnIndex === 1) {
        // Real usage from provider
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 30, completion_tokens: 15, total_tokens: 45 },
          })}\n\n`,
        );
      } else {
        // No usage returned -> must be marked (ước lượng)
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: 'stop' }],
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

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (mockServer.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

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
    mockServer.closeAllConnections?.();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Ignore transient Windows handle lock on temp cleanup.
    }
  });

  await app.evaluate(({ dialog }, pickedRoot: string) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [pickedRoot] })) as typeof dialog.showOpenDialog;
  }, projectsRoot);

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="empty-pick-projects-root-btn"]');
  await page.click('[data-testid="empty-pick-projects-root-btn"]');
  await page.waitForSelector('[data-testid="project-branch-usage-proj"]');

  // Configure openai-compatible with an unknown custom model name ("my-custom-ollama:3b")
  await page.click('[data-testid="open-settings-btn"]');
  await page.waitForSelector('[data-testid="settings-openai-baseurl-input"]');
  await page.fill('[data-testid="settings-openai-baseurl-input"]', baseUrl);
  await page.fill('[data-testid="settings-openai-model-input"]', 'my-custom-ollama:3b');
  await page.selectOption('[data-testid="settings-provider-select"]', 'openai-compatible');
  await page.click('[data-testid="save-provider-config-btn"]');
  await page.waitForSelector('[data-testid="provider-config-msg"]');

  // Start chat session
  await page.click('[data-testid="nav-workspace"]');
  await page.click('[data-testid="new-session-btn-usage-proj"]');
  await page.waitForSelector('[data-testid="composer-status-bar"]');

  // Unknown model must say "chưa rõ giới hạn", never fabricate a limit
  const statusBefore = await page.locator('[data-testid="composer-status-bar"]').innerText();
  assert.match(statusBefore, /my-custom-ollama:3b/);
  assert.match(statusBefore, /chưa rõ giới hạn/i);

  // Turn 1 (real usage = 45)
  await page.fill('[data-testid="chat-input"]', 'Lượt 1');
  await page.click('[data-testid="chat-send-btn"]');
  await page.waitForFunction(() => {
    const msgs = document.querySelectorAll('[data-testid="chat-msg-assistant"]');
    return msgs.length >= 1 && msgs[0]!.getAttribute('data-status') === 'COMPLETED';
  });
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="composer-status-bar"]');
    return el && el.textContent?.includes('Lượt này: 45 token');
  });

  // Turn 2 (no usage returned -> ước lượng)
  await page.fill('[data-testid="chat-input"]', 'Lượt 2');
  await page.click('[data-testid="chat-send-btn"]');
  await page.waitForFunction(() => {
    const msgs = document.querySelectorAll('[data-testid="chat-msg-assistant"]');
    return msgs.length >= 2 && msgs[1]!.getAttribute('data-status') === 'COMPLETED';
  });
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="composer-status-bar"]');
    return el && /Lượt này: \d+.*token \(ước lượng\)/.test(el.textContent ?? '');
  });

  // Turn 3 (error -> errorCount = 1)
  await page.fill('[data-testid="chat-input"]', 'Lượt 3 lỗi');
  await page.click('[data-testid="chat-send-btn"]');
  await page.waitForFunction(() => {
    const msgs = document.querySelectorAll('[data-testid="chat-msg-assistant"]');
    return msgs.length >= 3 && msgs[2]!.getAttribute('data-status') === 'ERROR';
  });

  // Open Usage screen and verify breakdowns
  await page.click('[data-testid="nav-usage"]');
  await page.waitForSelector('[data-testid="usage-panel"]');
  const reqText = await page.locator('[data-testid="usage-total-requests"]').innerText();
  const errText = await page.locator('[data-testid="usage-total-errors"]').innerText();
  const totText = await page.locator('[data-testid="usage-total-tokens"]').innerText();
  assert.match(reqText, /3/);
  assert.match(errText, /1/);
  assert.match(totText, /có ước lượng/i);
  assert.ok((await page.locator('[data-testid="usage-by-session"] tbody tr').count()) >= 1);
  assert.ok((await page.locator('[data-testid="usage-by-day"] tbody tr').count()) >= 1);
  assert.ok((await page.locator('[data-testid="usage-by-provider"] tbody tr').count()) >= 1);

  // Test near-limit warning & summarize/trim compaction in a dedicated Electron launch with override
  await app.close();

  const app2 = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: appDataDir,
      GOVERNANCE_MCP_DATA_DIR: mcpDataDir,
      GOVERNANCE_BRIDGE_DIR: bridgeDir,
      GOVERNANCE_HEADLESS: '0',
      GOVERNANCE_TEST_CONTEXT_LIMIT_OVERRIDE: '120',
    },
  });
  t.after(async () => {
    await app2.close().catch(() => {});
  });
  const page2 = await app2.firstWindow();
  await page2.waitForSelector('[data-testid^="session-item-"]');
  await page2.locator('[data-testid^="session-item-"]').first().click();
  await page2.waitForSelector('[data-testid="context-near-limit-banner"]');

  const msgCountBefore = await page2.locator('[data-testid^="chat-msg-"]').count();
  assert.ok(msgCountBefore >= 6);
  await page2.click('[data-testid="summarize-history-btn"]');
  await page2.waitForFunction(
    (beforeCount: number) => document.querySelectorAll('[data-testid^="chat-msg-"]').length < beforeCount,
    msgCountBefore,
  );
  const systemSummaryText = await page2.locator('[data-testid="chat-msg-system"]').first().innerText();
  assert.match(systemSummaryText, /Tóm tắt lịch sử trước đó/);
  await app2.close().catch(() => {});
});
