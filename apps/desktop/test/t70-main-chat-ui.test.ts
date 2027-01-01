import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

function initGitRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@governance.local'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Gov Test'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Governance Demo\n\nTài liệu mẫu.\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
}

async function startMockOpenAiServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const sampleMarkdown = [
    '## Kiểm tra trạng thái dự án',
    '',
    'Hệ thống đã sẵn sàng với các bảo vệ sau:',
    '- Phê duyệt Owner qua hộp thoại native (mặc định **Từ chối**).',
    '- Chế độ quyền hiển thị trực tiếp trong khung soạn thảo.',
    '',
    'Tham khảo [Tài liệu kiến trúc](https://example.com/architecture) hoặc kiểm tra mã mẫu:',
    '',
    '```ts',
    'export function evaluatePolicy(mode: "REVIEW" | "AUTO" | "TURBO"): string {',
    '  return `policy:${mode}`;',
    '}',
    '```',
    '',
    'Kiểm tra thoát HTML: <script>window.__xss=1</script> <img src=x onerror="window.__xss=2">',
  ].join('\n');

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'qwen2.5-coder:7b' }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      req.on('data', () => {});
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: sampleMarkdown }, finish_reason: null }],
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
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock OpenAI server');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

test('T70 Stage 1: Main chat UI (Light & Dark, SafeMarkdown, external link prompt, Ctrl+K, collapsible panels)', async (t) => {
  const mockLlm = await startMockOpenAiServer();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t70-ui-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const mcpDataDir = path.join(tempRoot, 'mcp-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projMain = path.join(projectsRoot, 'governance-app');
  const projNotes = path.join(projectsRoot, 'docs-workspace');
  fs.mkdirSync(projMain, { recursive: true });
  fs.mkdirSync(projNotes, { recursive: true });
  initGitRepo(projMain);
  initGitRepo(projNotes);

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
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  // Intercept native dialogs: record dialog options and deny external link by returning response 1 (Từ chối)
  await app.evaluate(({ dialog }, pickedRoot: string) => {
    const g = globalThis as unknown as { __t70DialogCalls?: Array<Record<string, unknown>> };
    g.__t70DialogCalls = [];
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const opts = (args.length === 2 ? args[1] : args[0]) as Record<string, unknown>;
      g.__t70DialogCalls!.push(opts);
      const title = String(opts?.title ?? '');
      if (title.includes('Liên kết ngoài')) {
        return { response: 1, checkboxChecked: false };
      }
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [pickedRoot],
    })) as typeof dialog.showOpenDialog;
  }, projectsRoot);

  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });

  // Verify zero external network requests from renderer (offline fonts/scripts rule)
  const externalRequests: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (!url.startsWith('file://')) {
      externalRequests.push(url);
    }
  });

  await page.waitForSelector('[data-testid="empty-pick-projects-root-btn"]');
  await page.click('[data-testid="empty-pick-projects-root-btn"]');
  await page.waitForSelector('[data-testid="project-branch-governance-app"]');

  // Configure OpenAI-compatible mock chat provider in Settings
  await page.click('[data-testid="open-settings-btn"]');
  await page.waitForSelector('[data-testid="settings-panel"]');
  await page.fill('[data-testid="settings-openai-baseurl-input"]', mockLlm.baseUrl);
  await page.fill('[data-testid="settings-openai-model-input"]', 'qwen2.5-coder:7b');
  await page.click('[data-testid="save-provider-config-btn"]');
  await page.waitForSelector('[data-testid="provider-config-msg"]');
  await page.selectOption('[data-testid="settings-provider-select"]', 'openai-compatible');

  // Return to Workspace and create a chat session via "+ Chat mới"
  await page.click('[data-testid="nav-workspace"]');
  await page.click('[data-testid="new-chat-btn"]');
  await page.waitForSelector('[data-testid="chat-panel"]');

  // Verify inline composer selectors exist
  await page.waitForSelector('[data-testid="composer-project-select"]');
  await page.waitForSelector('[data-testid="session-permission-select"]');

  // Send a message and wait for assistant markdown response
  await page.fill('[data-testid="chat-input"]', 'Tóm tắt trạng thái dự án hiện tại và ví dụ policy.');
  await page.click('[data-testid="chat-send-btn"]');
  await page.waitForSelector('[data-testid="chat-msg-assistant"][data-status="COMPLETED"]', {
    timeout: 15_000,
  });

  // Verify SafeMarkdown rendered code block + copy button, escaped raw HTML, and zero XSS execution
  await page.waitForSelector('[data-testid="md-code-block"]');
  const copyBtnText = await page.textContent('[data-testid="code-copy-btn"]');
  assert.equal(copyBtnText?.trim(), 'Sao chép');

  const assistantText = await page.textContent('[data-testid="chat-msg-assistant"]');
  assert.ok(assistantText?.includes('<script>window.__xss=1</script>'));
  const xssValue = await page.evaluate(() => (window as unknown as { __xss?: unknown }).__xss);
  assert.equal(xssValue, undefined);

  // Clicking external link must trigger native confirmation dialog defaulting to Từ chối
  await page.click('a.md-link');
  await page.waitForTimeout(200);
  const dialogCalls = await app.evaluate(() => {
    const g = globalThis as unknown as { __t70DialogCalls?: Array<Record<string, unknown>> };
    return g.__t70DialogCalls ?? [];
  });
  const extDialog = dialogCalls.find((d) => String(d.title ?? '').includes('Liên kết ngoài'));
  assert.ok(extDialog, 'Expected native confirmation dialog for external link');
  assert.equal(extDialog.defaultId, 1);
  assert.equal(extDialog.cancelId, 1);
  assert.ok(String(extDialog.detail ?? '').includes('https://example.com/architecture'));

  // Verify right panel starts closed by default, then open via topbar buttons
  assert.equal(await page.locator('[data-testid="right-inspector-panel"]').count(), 0);
  await page.click('[data-testid="open-inspector-btn"]');
  await page.waitForSelector('[data-testid="file-inspector-panel"]');
  await page.click('[data-testid="open-logs-btn"]');
  await page.waitForSelector('[data-testid="event-log-panel"]');
  await page.click('[data-testid="right-tab-agent"]');
  await page.waitForSelector('[data-testid="orchestrator-panel"]');
  // Close right panel again so main chat screenshot is clean & focused
  await page.click('[data-testid="toggle-right-panel-btn"]');
  assert.equal(await page.locator('[data-testid="right-inspector-panel"]').count(), 0);

  // Test Ctrl+K Command Palette
  await page.keyboard.press('Control+k');
  await page.waitForSelector('[data-testid="command-palette"]');
  await page.fill('[data-testid="command-palette-input"]', 'docs-workspace');
  const firstItemText = await page.textContent('[data-testid="command-palette-item-0"]');
  assert.ok(firstItemText?.includes('docs-workspace'));
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-testid="command-palette"]', { state: 'detached' });

  // Test collapsible sidebar & right panel via shortcuts
  await page.keyboard.press('Control+b');
  const sidebarCollapsed = await page.getAttribute('[data-testid="sidebar"]', 'aria-hidden');
  assert.equal(sidebarCollapsed, 'true');
  await page.keyboard.press('Control+b');
  const sidebarExpanded = await page.getAttribute('[data-testid="sidebar"]', 'aria-hidden');
  assert.equal(sidebarExpanded, 'false');

  // Capture Dark & Light screenshots if requested
  const reviewDir = process.env.GOVERNANCE_T70_REVIEW_DIR;
  if (reviewDir) {
    fs.mkdirSync(reviewDir, { recursive: true });
    // Ensure dark mode first
    const curTheme = await page.evaluate(() => document.documentElement.dataset.theme);
    if (curTheme !== 'dark') {
      await page.click('[data-testid="theme-toggle-btn"]');
    }
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(reviewDir, '01-main-dark.png') });

    // Switch to light mode
    await page.click('[data-testid="theme-toggle-btn"]');
    await page.waitForTimeout(150);
    const lightTheme = await page.evaluate(() => document.documentElement.dataset.theme);
    assert.equal(lightTheme, 'light');
    await page.screenshot({ path: path.join(reviewDir, '01-main-light.png') });
  } else {
    // Still test theme toggle even without screenshot dir
    await page.click('[data-testid="theme-toggle-btn"]');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  }

  assert.deepEqual(externalRequests, []);
});
