import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';
import {
  buildWorktreeMergeDialogOptions,
  DENY_BUTTON_LABEL,
  summarizeDiffForNativeDialog,
} from '../src/shared/approval-dialogs.ts';
import {
  extractEvidenceDetailsVi,
  formatEvidenceSentenceVi,
} from '../src/renderer/utils/formatters.ts';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

test('T78-1: formatEvidenceSentenceVi extracts concrete action and file paths from payload', () => {
  const details = extractEvidenceDetailsVi({
    evidenceId: 'ev_1',
    timestampUtc: '2027-01-01T00:00:00.000Z',
    producedByRole: 'EXECUTOR',
    executionPath: 'CORE_LOCAL',
    sessionId: 'sess_1',
    correlationId: 'corr_1',
    integrityStatus: 'VERIFIED',
    payload: {
      goal: 'Sửa cấu hình Vite',
      filesChanged: ['src/main.ts', 'vite.config.ts'],
    },
  });
  assert.match(details.sentence, /Sửa cấu hình Vite/);
  assert.match(details.sentence, /2 file: src\/main\.ts, vite\.config\.ts/);
  assert.deepEqual(details.files, ['src/main.ts', 'vite.config.ts']);
  assert.equal(formatEvidenceSentenceVi({
    evidenceId: 'ev_2',
    timestampUtc: '2027-01-01T00:00:00.000Z',
    producedByRole: 'OWNER',
    executionPath: 'CORE_LOCAL',
    sessionId: 'sess_2',
    correlationId: 'corr_2',
    integrityStatus: 'VERIFIED',
    payload: {
      branchName: 'gov/exec/task_1',
      targetBranch: 'main',
      filesChanged: ['README.md'],
    },
  }), 'Chủ sở hữu đã gộp nhánh gov/exec/task_1 vào main (1 file: README.md).');
});

test('T78-2: summarizeDiffForNativeDialog bounds long diffs while preserving file list and Từ chối default', () => {
  const longDiff = Array.from({ length: 120 }, (_, i) => `+line ${i} ${'x'.repeat(20)}`).join('\n');
  const summary = summarizeDiffForNativeDialog(longDiff, ['src/a.ts', 'src/b.ts'], 400);
  assert.ok(summary.length < 900);
  assert.match(summary, /Tóm tắt diff dài/);
  assert.match(summary, /src\/a\.ts, src\/b\.ts/);
  assert.match(summary, /xem đầy đủ trong ứng dụng/);

  const dialogOpts = buildWorktreeMergeDialogOptions({
    projectId: 'proj_1',
    branchName: 'gov/exec/1',
    targetBranch: 'main',
    filesChanged: ['src/a.ts', 'src/b.ts'],
    diffText: longDiff,
  });
  assert.equal(dialogOpts.buttons[1], DENY_BUTTON_LABEL);
  assert.equal(dialogOpts.defaultId, 1);
  assert.equal(dialogOpts.cancelId, 1);
  assert.ok(dialogOpts.detail.length < 1800);
});

test('T78-3: E2E long diff toggle keeps approve button visible and WorkScreen shows detailed evidence', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t78-e2e-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const mcpDataDir = path.join(tempRoot, 'mcp-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 't78-proj');
  fs.mkdirSync(projDir, { recursive: true });
  execFileSync('git', ['init'], { cwd: projDir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: projDir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: projDir });
  fs.writeFileSync(path.join(projDir, 'README.md'), '# T78\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: projDir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: projDir });

  const bigFileContent = Array.from({ length: 40 }, (_, i) => `Dòng nội dung số ${i + 1} để tạo diff dài.`).join('\n');

  const mockServer = http.createServer(async (req, res) => {
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const alreadyWrote = (parsed.messages ?? []).some((m) =>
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
                      id: 'call_t78_1',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({
                          relativePath: 'long-diff-output.txt',
                          content: bigFileContent,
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
      } else {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Đã ghi file dài.' }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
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
  await page.waitForSelector('[data-testid="empty-pick-projects-root-btn"]');
  await page.click('[data-testid="empty-pick-projects-root-btn"]');
  await page.waitForSelector('[data-testid="project-branch-t78-proj"]');

  // Configure openai-compatible as Executor
  await page.click('[data-testid="open-settings-btn"]');
  await page.fill('[data-testid="settings-openai-baseurl-input"]', `http://127.0.0.1:${port}`);
  await page.fill('[data-testid="settings-openai-model-input"]', 'qwen2.5-coder:3b');
  await page.selectOption('[data-testid="settings-executor-select"]', 'openai-compatible');
  await page.click('[data-testid="save-provider-config-btn"]');
  await page.waitForSelector('[data-testid="provider-config-msg"]');

  // Run task producing long diff
  await page.click('[data-testid="nav-workspace"]');
  await page.click('[data-testid="new-session-btn-t78-proj"]');
  await page.click('[data-testid="toggle-right-panel-btn"]');
  await page.fill('[data-testid="orchestrator-goal-input"]', 'Tạo file long-diff-output.txt');
  await page.click('[data-testid="delegate-task-btn"]');
  await page.waitForSelector('[data-testid="approve-merge-btn"]', { timeout: 20_000 });

  // Open WorkScreen, expand long diff, verify approve button remains visible, and approve
  await page.click('[data-testid="nav-work"]');
  await page.waitForSelector('[data-testid="toggle-full-diff-btn"]');
  await page.click('[data-testid="toggle-full-diff-btn"]');
  assert.equal(await page.locator('[data-testid="approve-merge-btn"]').isVisible(), true);
  await page.click('[data-testid="approve-merge-btn"]');
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="approve-merge-btn"]'),
    { timeout: 15_000 },
  );

  // Refresh evidence and verify work history shows concrete action & file path
  await page.click('[data-testid="refresh-evidence-btn"]');
  await page.waitForSelector('[data-testid="evidence-row"]');
  const evidenceText = await page.locator('[data-testid="evidence-list"]').innerText();
  assert.match(evidenceText, /long-diff-output\.txt/);
  await app.close().catch(() => {});
});
