import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';
import { AuditAndEvidenceStore } from '@governance/core';
import { buildDeleteSessionDialogOptions, DENY_BUTTON_LABEL } from '../src/shared/approval-dialogs.ts';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

test('T83-1: buildDeleteSessionDialogOptions defaults to Từ chối and explains audit/evidence preservation', () => {
  const opts = buildDeleteSessionDialogOptions({ sessionId: 'sess_1', title: 'Chat demo' });
  assert.equal(opts.buttons[1], DENY_BUTTON_LABEL);
  assert.equal(opts.defaultId, 1);
  assert.equal(opts.cancelId, 1);
  assert.match(opts.detail, /audit/i);
  assert.match(opts.detail, /evidence/i);
});

test('T83-2: V2 UI shell E2E (minimal topbar, composer +/model/context ring, sidebar menu rename/pin/archive/delete keeping audit+evidence, unified Settings, 3 screenshots)', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t83-e2e-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const mcpDataDir = path.join(tempRoot, 'mcp-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projMain = path.join(projectsRoot, 'governance-app');
  const projDocs = path.join(projectsRoot, 'docs-notes');
  fs.mkdirSync(projMain, { recursive: true });
  fs.mkdirSync(projDocs, { recursive: true });
  fs.writeFileSync(path.join(projMain, 'README.md'), '# Governance\n', 'utf8');

  const sampleMarkdown = [
    'Đã kiểm tra cấu trúc dự án `governance-app`:',
    '',
    '- Luồng phê duyệt native hoạt động bình thường (mặc định **Từ chối**).',
    '- Panel bên phải mặc định đóng để tập trung vào hội thoại.',
    '',
    '```ts',
    'export function checkPolicy(mode: "REVIEW" | "AUTO" | "TURBO"): string {',
    '  return `mode:${mode}`;',
    '}',
    '```',
  ].join('\n');

  const mockServer = http.createServer(async (req, res) => {
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      for await (const _chunk of req) {
        // drain
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: sampleMarkdown }, finish_reason: null }],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 180, completion_tokens: 95, total_tokens: 275 },
        })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (mockServer.address() as { port: number }).port;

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
      // ignore transient Windows handle lock
    }
  });

  await app.evaluate(({ dialog }, pickedRoot: string) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [pickedRoot] })) as typeof dialog.showOpenDialog;
  }, projectsRoot);

  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.waitForSelector('[data-testid="empty-pick-projects-root-btn"]');
  await page.click('[data-testid="empty-pick-projects-root-btn"]');
  await page.waitForSelector('[data-testid="project-branch-governance-app"]');

  // Verify sidebar bottom has ONLY Chờ duyệt and Cài đặt
  const navButtons = await page.locator('[data-testid="sidebar-nav"] button').allTextContents();
  assert.equal(navButtons.length, 2);
  assert.match(navButtons[0] ?? '', /Chờ duyệt/);
  assert.match(navButtons[1] ?? '', /Cài đặt/);

  // Configure mock openai-compatible chat model via Settings -> Model & Quyền
  await page.click('[data-testid="open-settings-btn"]');
  await page.waitForSelector('[data-testid="settings-hub"]');
  await page.fill('[data-testid="settings-openai-baseurl-input"]', `http://127.0.0.1:${port}`);
  await page.fill('[data-testid="settings-openai-model-input"]', 'qwen2.5-coder:3b');
  await page.selectOption('[data-testid="settings-provider-select"]', 'openai-compatible');
  await page.click('[data-testid="save-provider-config-btn"]');
  await page.waitForSelector('[data-testid="provider-config-msg"]');

  // Return to Chat and create 2 sessions in governance-app
  await page.click('[data-testid="back-to-chat-btn"]');
  await page.click('[data-testid="new-session-btn-governance-app"]');
  await page.waitForSelector('[data-testid="chat-input"]');

  // Verify minimal topbar + right panel closed by default + composer controls
  assert.equal(await page.locator('[data-testid="right-inspector-panel"]').count(), 0);
  assert.equal(await page.locator('[data-testid="topbar-chat-title"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="topbar-connection-status"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="toggle-right-panel-btn"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="kill-switch-btn"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="composer-plus-btn"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="session-permission-select"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="composer-model-select"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="composer-context-ring"]').isVisible(), true);

  // Send a message for realistic chat screenshot
  await page.fill('[data-testid="chat-input"]', 'Kiểm tra nhanh cấu trúc dự án governance-app giúp tôi.');
  await page.click('[data-testid="chat-send-btn"]');
  await page.waitForFunction(() => {
    const msgs = document.querySelectorAll('[data-testid="chat-msg-assistant"]');
    return msgs.length >= 1 && msgs[0]!.getAttribute('data-status') === 'COMPLETED';
  });

  const reviewDir = 'C:\\PROJECT\\ui-review';
  fs.mkdirSync(reviewDir, { recursive: true });
  await page.screenshot({ path: path.join(reviewDir, '01-chat.png') });

  // Create a second session so we can test ⋯ menu + screenshot 02-sidebar-menu.png
  await page.click('[data-testid="new-session-btn-governance-app"]');
  const firstSessMenuBtn = page.locator('[data-testid^="session-menu-btn-"]').first();
  await firstSessMenuBtn.click({ force: true });
  await page.waitForSelector('[data-testid="session-menu-popover"]');
  await page.screenshot({ path: path.join(reviewDir, '02-sidebar-menu.png') });

  // Rename
  await page.click('[data-testid="session-action-rename"]');
  await page.fill('[data-testid="session-rename-input"]', 'Phiên đã đổi tên');
  await page.click('[data-testid="session-rename-save-btn"]');
  await page.waitForFunction(() => document.body.innerText.includes('Phiên đã đổi tên'));

  // Pin
  await page.locator('[data-testid^="session-menu-btn-"]').nth(1).click({ force: true });
  await page.click('[data-testid="session-action-pin"]');
  await page.waitForSelector('.session-pin-badge');

  // Archive
  await page.locator('[data-testid^="session-menu-btn-"]').first().click({ force: true });
  await page.click('[data-testid="session-action-archive"]');
  await page.waitForFunction(() => document.body.innerText.includes('(Lưu trữ)'));

  // Create an audit + evidence record via Gateway before deleting a chat, then verify audit+evidence stay intact!
  const treeBefore = await page.evaluate(() => window.governance.getWorkspaceTree());
  assert.equal(treeBefore.ok, true);
  if (treeBefore.ok) {
    const targetSess = treeBefore.sessions[0]!;
    await page.evaluate(
      async (args) => {
        const res = await window.governance.gatewayRequestAction({
          kind: 'WRITE_FILE',
          projectId: args.projectId,
          sessionId: args.sessionId,
          relativePath: 't83-audit-check.txt',
          content: 'preserve audit and evidence',
        });
        if (res.ok && res.code === 'APPROVAL_REQUIRED' && res.approvalId && res.actionHash) {
          await window.governance.gatewayDecideApproval({
            approvalId: res.approvalId,
            actionHash: res.actionHash,
            approved: true,
          });
        }
      },
      { projectId: targetSess.projectId, sessionId: targetSess.sessionId },
    );
  }
  const auditStore = new AuditAndEvidenceStore(appDataDir);
  auditStore.writeEvidence({
    producedByRole: 'OWNER',
    executionPath: 'CORE_LOCAL',
    sessionId: treeBefore.ok ? treeBefore.sessions[0]!.sessionId : 'sess_t83',
    correlationId: 'corr_t83_keep_me',
    integrityStatus: 'VERIFIED',
    payload: { action: 'T83 preserve evidence check' },
  });
  const auditFile = path.join(appDataDir, 'audit', 'security-audit.jsonl');
  const evDir = path.join(appDataDir, 'evidence');
  const auditLinesBefore = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).length;
  const evFilesBefore = fs.readdirSync(evDir).filter((f) => f.endsWith('.json')).length;
  assert.ok(auditLinesBefore >= 1);
  assert.ok(evFilesBefore >= 1);

  const countBeforeDelete = await page.locator('[data-testid^="session-item-"]').count();
  await page.locator('[data-testid^="session-menu-btn-"]').first().click({ force: true });
  await page.click('[data-testid="session-action-delete"]');
  await page.waitForFunction(
    (expected: number) => document.querySelectorAll('[data-testid^="session-item-"]').length === expected,
    countBeforeDelete - 1,
  );
  // Audit & evidence MUST be preserved!
  const auditLinesAfter = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).length;
  const evFilesAfter = fs.readdirSync(evDir).filter((f) => f.endsWith('.json')).length;
  assert.ok(auditLinesAfter >= auditLinesBefore);
  assert.equal(evFilesAfter, evFilesBefore);

  // Open Settings hub, verify 6 groups + search box, and capture 03-settings.png
  await page.click('[data-testid="open-settings-btn"]');
  await page.waitForSelector('[data-testid="settings-hub"]');
  assert.equal(await page.locator('[data-testid="settings-tab-models"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="nav-projects"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="nav-connections"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="nav-extensions"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="nav-usage"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="nav-work"]').isVisible(), true);
  await page.screenshot({ path: path.join(reviewDir, '03-settings.png') });

  // Test search filter in Settings
  await page.fill('[data-testid="settings-search-input"]', 'Mở rộng');
  assert.equal(await page.locator('[data-testid="nav-extensions"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="nav-projects"]').count(), 0);

  await app.close().catch(() => {});
});
