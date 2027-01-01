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
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
}

async function startLoopbackOpenAiServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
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
                        id: 'call_t51_1',
                        function: {
                          name: 'write_file',
                          arguments: JSON.stringify({
                            relativePath: 't51-split.txt',
                            content: 'split-view-real-data',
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
            choices: [{ delta: { content: 'Split View task complete' }, finish_reason: null }],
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

test('T51: Split View links Orchestrator delegation card to side-by-side Executor pane with real persisted EventBus data', async (t) => {
  const mockLlm = await startLoopbackOpenAiServer();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t51-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'split-proj');
  fs.mkdirSync(projDir, { recursive: true });
  initGitRepo(projDir);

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

  t.after(async () => {
    await app.close().catch(() => {});
    await mockLlm.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-split-proj"]', { timeout: 15_000 });

  // Configure real openai-compatible adapter via Settings UI
  await page.click('[data-testid="open-settings-btn"]');
  await page.waitForSelector('[data-testid="settings-panel"]');
  await page.selectOption('[data-testid="settings-executor-select"]', 'openai-compatible');
  await page.fill('[data-testid="settings-openai-baseurl-input"]', mockLlm.baseUrl);
  await page.fill('[data-testid="settings-openai-model-input"]', 'qwen2.5-coder:7b');
  await page.click('[data-testid="save-provider-config-btn"]');
  await page.waitForSelector('[data-testid="provider-config-msg"]');
  await page.click('[data-testid="open-settings-btn"]');

  // Create & select root Orchestrator session
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected tree');
  const pid = tree.projects[0]!.projectId;
  const sess = await page.evaluate(
    (p: string) => window.governance.createRootSession({ projectId: p, title: 'T51 Orch', role: 'ORCHESTRATOR' }),
    pid,
  );
  if (!sess.ok) throw new Error('expected session');
  await page.reload();
  await page.waitForSelector(`[data-testid="session-item-${sess.session.sessionId}"]`, { timeout: 15_000 });
  await page.click(`[data-testid="session-item-${sess.session.sessionId}"]`);

  // Delegate task (open right panel first since it defaults to closed in T70)
  await page.click('[data-testid="toggle-right-panel-btn"]');
  await page.fill('[data-testid="orchestrator-goal-input"]', 'Create t51-split.txt');
  await page.click('[data-testid="delegate-task-btn"]');

  // Wait for delegation card to show COMPLETED + report summary
  await page.waitForFunction(
    () => {
      const card = document.querySelector('[data-testid="delegation-card"]');
      const txt = card?.textContent ?? '';
      return txt.includes('COMPLETED') && txt.includes('Split View task complete');
    },
    undefined,
    { timeout: 20_000 },
  );

  // Open child Executor pane in Split View
  await page.click('[data-testid="open-split-child-btn"]');
  await page.waitForSelector('[data-testid="secondary-session-pane"]', { timeout: 10_000 });

  // Verify real persisted EventBus events in secondary pane
  await page.waitForFunction(
    () => {
      const pane = document.querySelector('[data-testid="secondary-session-pane"]');
      const txt = pane?.textContent ?? '';
      return (
        txt.includes('DELEGATION_SENT') &&
        txt.includes('EXECUTOR_TOOL_CALL') &&
        txt.includes('write_file') &&
        txt.includes('EXECUTOR_REPORT')
      );
    },
    undefined,
    { timeout: 10_000 },
  );

  // Approve merge and verify file
  await page.waitForSelector('[data-testid="approve-merge-btn"]', { timeout: 10_000 });
  await page.click('[data-testid="approve-merge-btn"]');
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(projDir, 't51-split.txt'))) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(fs.readFileSync(path.join(projDir, 't51-split.txt'), 'utf8'), 'split-view-real-data');

  // Close Split View
  await page.click('[data-testid="close-split-btn"]');
  const secCount = await page.locator('[data-testid="secondary-session-pane"]').count();
  assert.equal(secCount, 0);
});
