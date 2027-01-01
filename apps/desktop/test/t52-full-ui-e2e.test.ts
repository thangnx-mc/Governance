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
        const isChatPrompt = body.messages.some(
          (m) => typeof m.content === 'string' && m.content.includes('Tóm tắt trạng thái dự án daily-proj'),
        );
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (isChatPrompt) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    content:
                      'Dự án daily-proj đang hoạt động bình thường trên nhánh main. Bạn có thể giao việc qua Orchestrator hoặc kiểm tra bằng chứng ở tab Công việc.',
                  },
                  finish_reason: null,
                },
              ],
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
        const wantsSecondFile = body.messages.some((m) => m.content.includes('Create t52-ui-2.txt'));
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
                            relativePath: wantsSecondFile ? 't52-ui-2.txt' : 't52-ui.txt',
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
  const secondProjDir = path.join(projectsRoot, 'notes-repo');
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(secondProjDir, { recursive: true });
  initGitRepo(projDir);
  initGitRepo(secondProjDir);

  // Create mock OAuth metadata probe server (simulating DNS propagation delay before 200)
  let probeStatus = 503;
  const probeServer = http.createServer((req, res) => {
    if (req.url === '/.well-known/oauth-authorization-server') {
      res.writeHead(probeStatus, { 'Content-Type': 'application/json' });
      res.end(probeStatus === 200 ? JSON.stringify({ issuer: 'https://t52-daily-demo.trycloudflare.com' }) : '{}');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => probeServer.listen(0, '127.0.0.1', () => resolve()));
  const probeAddr = probeServer.address();
  if (!probeAddr || typeof probeAddr === 'string') throw new Error('Failed to bind probe server');
  const probeBaseUrl = `http://127.0.0.1:${probeAddr.port}`;

  // Create fake cloudflared script for deterministic Tunnel UI testing
  const fakeCloudflared = path.join(tempRoot, 'fake-cloudflared.mjs');
  fs.writeFileSync(
    fakeCloudflared,
    `console.error('https://t52-daily-demo.trycloudflare.com'); setInterval(() => {}, 1000);\n`,
    'utf8',
  );

  const screenshotsDir = process.env.GOVERNANCE_UI_REVIEW_DIR || 'C:\\PROJECT\\ui-review';
  fs.mkdirSync(screenshotsDir, { recursive: true });
  for (const entry of fs.readdirSync(screenshotsDir)) {
    if (entry.toLowerCase().endsWith('.png')) {
      fs.unlinkSync(path.join(screenshotsDir, entry));
    }
  }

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
      GOVERNANCE_TUNNEL_PROBE_BASE_URL: probeBaseUrl,
      GOVERNANCE_TUNNEL_DNS_INITIAL_DELAY_MS: '200',
      GOVERNANCE_TUNNEL_DNS_POLL_INTERVAL_MS: '150',
      GOVERNANCE_HEADLESS: '0',
    },
  });

  t.after(async () => {
    await app.close().catch(() => {});
    await mockLlm.close().catch(() => {});
    await new Promise<void>((resolve) => {
      probeServer.closeAllConnections?.();
      probeServer.close(() => resolve());
    }).catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }, pickedRoot: string) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [pickedRoot] })) as typeof dialog.showOpenDialog;
  }, projectsRoot);

  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800);
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForSelector('[data-testid="workspace-empty-state"]', { timeout: 15_000 });
  await page.waitForSelector('[data-testid="empty-pick-projects-root-btn"]', { timeout: 10_000 });
  assert.equal(await page.locator('[data-testid="boot-loading-state"]').count(), 0);
  assert.equal(await page.locator('[data-testid="orchestrator-panel"]').count(), 0);

  // 0. Capture empty/unconfigured state (06-error.png)
  await page.screenshot({ path: path.join(screenshotsDir, '06-error.png') });

  // 1. Projects tab: Pick Projects Root -> open MCP scope picker before native dialog -> Approve MCP on daily-proj -> capture 02-projects.png -> Verify revoke & re-approve
  await page.click('[data-testid="nav-projects"]');
  await page.waitForSelector('[data-testid="projects-panel"]', { timeout: 10_000 });
  await page.click('[data-testid="pick-projects-root-btn"]');
  await page.waitForSelector('[data-testid="projects-row-daily-proj"]', { timeout: 10_000 });
  await page.waitForSelector('[data-testid="projects-row-notes-repo"]', { timeout: 10_000 });

  await page.click('[data-testid="approve-mcp-btn-daily-proj"]');
  await page.waitForSelector('[data-testid="mcp-scope-picker-daily-proj"]', { timeout: 10_000 });
  assert.equal(loadAllVerifiedWorkspaceApprovals(mcpDataDir).length, 0);
  await page.click('[data-testid="confirm-mcp-scope-btn"]');
  await page.waitForSelector('[data-testid="revoke-mcp-btn-daily-proj"]', { timeout: 10_000 });
  const approvedList = loadAllVerifiedWorkspaceApprovals(mcpDataDir);
  assert.equal(approvedList.length, 1);
  assert.ok(approvedList[0]!.allowedReadRoots.includes('README.md'));
  assert.ok(approvedList[0]!.allowedDocRoots.includes('docs'));

  await page.screenshot({ path: path.join(screenshotsDir, '02-projects.png') });

  await page.click('[data-testid="revoke-mcp-btn-daily-proj"]');
  await page.waitForSelector('[data-testid="approve-mcp-btn-daily-proj"]', { timeout: 10_000 });
  assert.equal(loadAllVerifiedWorkspaceApprovals(mcpDataDir).length, 0);

  await page.click('[data-testid="approve-mcp-btn-daily-proj"]');
  await page.waitForSelector('[data-testid="mcp-scope-picker-daily-proj"]', { timeout: 10_000 });
  await page.click('[data-testid="confirm-mcp-scope-btn"]');
  await page.waitForSelector('[data-testid="revoke-mcp-btn-daily-proj"]', { timeout: 10_000 });

  // 2. Connections tab: verify 4-step locking -> select Cloudflare Quick Tunnel backup -> Start MCP + Start Tunnel -> Register OAuth Client (pending section) -> capture 03-connection.png BEFORE pairing code -> Create Pairing Code -> Revoke Client -> Stop
  await page.click('[data-testid="nav-connections"]');
  await page.waitForSelector('[data-testid="connections-panel"]', { timeout: 10_000 });
  const docToolsNote = (await page.textContent('[data-testid="connections-doc-tools-note"]')) ?? '';
  assert.ok(docToolsNote.includes('ghi thẳng trong thư mục được phép, không hỏi'));
  await page.click('[data-testid="connection-mode-quick"]');
  assert.equal(await page.locator('[data-testid="toggle-tunnel-btn"]').isDisabled(), true);
  assert.equal(await page.locator('[data-testid="copy-mcp-url-btn"]').isDisabled(), true);
  assert.equal(await page.locator('[data-testid="create-pairing-code-btn"]').isDisabled(), true);

  const startMcpRes = await page.evaluate(() => window.governance.connectionStartMcp({ port: 0 }));
  assert.equal(startMcpRes.ok, true);
  await page.click('[data-testid="refresh-connection-btn"]');
  await page.waitForFunction(
    () => !(document.querySelector('[data-testid="toggle-tunnel-btn"]') as HTMLButtonElement | null)?.disabled,
    undefined,
    { timeout: 10_000 },
  );
  assert.equal(await page.locator('[data-testid="copy-mcp-url-btn"]').isDisabled(), true);
  assert.equal(await page.locator('[data-testid="create-pairing-code-btn"]').isDisabled(), true);

  await page.click('[data-testid="toggle-tunnel-btn"]');
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="tunnel-dns-status"]')?.textContent ?? '').includes('Đang chờ DNS'),
    undefined,
    { timeout: 15_000 },
  );
  // Copy & pairing buttons stay locked while waiting for DNS
  assert.equal(await page.locator('[data-testid="copy-mcp-url-btn"]').isDisabled(), true);
  assert.equal(await page.locator('[data-testid="create-pairing-code-btn"]').isDisabled(), true);

  // Flip metadata probe to 200 and verify UI transitions to Ready and unlocks copy/pairing buttons
  probeStatus = 200;
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="tunnel-dns-status"]')?.textContent ?? '').includes('Sẵn sàng'),
    undefined,
    { timeout: 10_000 },
  );
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="mcp-url-display"]')?.textContent ?? '').includes('https://t52-daily-demo.trycloudflare.com/mcp'),
    undefined,
    { timeout: 10_000 },
  );
  assert.equal(await page.locator('[data-testid="copy-mcp-url-btn"]').isDisabled(), false);
  assert.equal(await page.locator('[data-testid="create-pairing-code-btn"]').isDisabled(), false);

  const connStatus = await page.evaluate(() => window.governance.connectionGetStatus());
  assert.equal(connStatus.ok, true);
  if (!connStatus.ok || !connStatus.bindUrl) throw new Error('expected bindUrl');
  const regResp = await fetch(`${connStatus.bindUrl}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'ChatGPT Web',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    }),
  });
  assert.equal(regResp.status, 201);
  const regJson = (await regResp.json()) as { client_id: string };

  await page.click('[data-testid="refresh-connection-btn"]');
  await page.waitForSelector('[data-testid="clients-pending-section"] [data-testid="oauth-client-row"]', { timeout: 10_000 });
  await page.screenshot({ path: path.join(screenshotsDir, '03-connection.png') });

  await page.click('[data-testid="create-pairing-code-btn"]');
  await page.waitForSelector('[data-testid="pairing-code-display"]', { timeout: 10_000 });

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

  // 3. Settings & Model Connection Test tab -> test invalid provider/model pairs -> valid config -> 04-models.png
  await page.click('[data-testid="open-settings-btn"]');
  await page.waitForSelector('[data-testid="settings-panel"]', { timeout: 10_000 });

  // Invalid pair test 1 (UI): openai-compatible + agy-plan-only
  await page.fill('[data-testid="settings-openai-model-input"]', 'agy-plan-only');
  await page.click('[data-testid="save-provider-config-btn"]');
  await page.waitForSelector('[data-testid="provider-config-error"]', { timeout: 5_000 });

  // Invalid pair test 2 (UI): anthropic + gpt-4o
  await page.fill('[data-testid="settings-openai-model-input"]', 'qwen2.5-coder:7b');
  await page.fill('[data-testid="settings-anthropic-model-input"]', 'gpt-4o');
  await page.click('[data-testid="save-provider-config-btn"]');
  await page.waitForSelector('[data-testid="provider-config-error"]', { timeout: 5_000 });

  // Invalid pair test 3 (IPC fail-closed): EXECUTOR = antigravity-cli & openai-compatible = agy-plan-only
  const badRoleRes = await page.evaluate(() =>
    window.governance.updateGlobalSettings({
      roleBindings: { ORCHESTRATOR: 'antigravity-cli', EXECUTOR: 'antigravity-cli' },
    }),
  );
  assert.equal(badRoleRes.ok, false);
  if (!badRoleRes.ok) assert.equal(badRoleRes.code, 'INVALID_PROVIDER_MODEL_PAIR');

  const badPairRes = await page.evaluate(() =>
    window.governance.updateGlobalSettings({
      providerConfigs: { 'openai-compatible': { model: 'agy-plan-only' } },
    }),
  );
  assert.equal(badPairRes.ok, false);
  if (!badPairRes.ok) assert.equal(badPairRes.code, 'INVALID_PROVIDER_MODEL_PAIR');

  // Valid configuration
  await page.fill('[data-testid="settings-anthropic-model-input"]', '');
  await page.selectOption('[data-testid="settings-provider-select"]', 'openai-compatible');
  await page.selectOption('[data-testid="settings-executor-select"]', 'openai-compatible');
  await page.fill('[data-testid="settings-openai-baseurl-input"]', mockLlm.baseUrl);
  await page.fill('[data-testid="settings-openai-model-input"]', 'qwen2.5-coder:7b');
  await page.click('[data-testid="save-provider-config-btn"]');
  await page.waitForSelector('[data-testid="provider-config-msg"]', { timeout: 10_000 });
  assert.ok(((await page.textContent('[data-testid="settings-chat-active-model"]')) ?? '').includes('qwen2.5-coder:7b'));
  assert.ok(((await page.textContent('[data-testid="settings-executor-active-model"]')) ?? '').includes('qwen2.5-coder:7b'));

  // Switching provider automatically updates active chat model
  await page.selectOption('[data-testid="settings-provider-select"]', 'antigravity-cli');
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="settings-chat-active-model"]')?.textContent ?? '').includes('agy-plan-only'),
    undefined,
    { timeout: 5_000 },
  );
  await page.selectOption('[data-testid="settings-provider-select"]', 'openai-compatible');
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="settings-chat-active-model"]')?.textContent ?? '').includes('qwen2.5-coder:7b'),
    undefined,
    { timeout: 5_000 },
  );

  // Multiline project policy rules (allow / ask / deny)
  await page.fill('[data-testid="project-allow-rules-input"]', 'git status\ngit diff');
  await page.fill('[data-testid="project-ask-rules-input"]', 'npm test');
  await page.fill('[data-testid="project-deny-rules-input"]', 'secrets');
  await page.click('[data-testid="save-project-policy-btn"]');

  await page.selectOption('[data-testid="test-provider-select"]', 'openai-compatible');
  await page.click('[data-testid="test-provider-health-btn"]');
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="provider-health-result"]')?.textContent ?? '').includes('[READY]'),
    undefined,
    { timeout: 10_000 },
  );
  await page.screenshot({ path: path.join(screenshotsDir, '04-models.png') });

  // 4. Main Workspace (Project/Session tree + Chat conversation) -> 01-main.png
  await page.click('[data-testid="nav-workspace"]');
  await page.click('[data-testid="new-session-btn-daily-proj"]');
  await page.waitForSelector('[data-testid="chat-panel"]', { timeout: 10_000 });
  await page.fill('[data-testid="chat-input"]', 'Tóm tắt trạng thái dự án daily-proj');
  await page.click('[data-testid="chat-send-btn"]');
  await page.waitForSelector('[data-testid="chat-msg-assistant"][data-status="COMPLETED"]', { timeout: 15_000 });
  await page.screenshot({ path: path.join(screenshotsDir, '01-main.png') });

  // 5. Work & Evidence tab (Pending approval + Worktree diff/merge + Evidence + Kill Switch) -> 05-work.png
  await page.click('[data-testid="toggle-right-panel-btn"]');
  await page.fill('[data-testid="orchestrator-goal-input"]', 'Create t52-ui.txt');
  await page.click('[data-testid="delegate-task-btn"]');
  await page.waitForSelector('[data-testid="approve-merge-btn"]', { timeout: 20_000 });

  await page.click('[data-testid="approve-merge-btn"]');
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(projDir, 't52-ui.txt'))) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(fs.readFileSync(path.join(projDir, 't52-ui.txt'), 'utf8'), 't52-daily-ui-verified');

  // Delegate a second task so a live worktree diff + Approve Merge button remains visible on the Work view
  await page.fill('[data-testid="orchestrator-goal-input"]', 'Create t52-ui-2.txt');
  await page.click('[data-testid="delegate-task-btn"]');
  await page.waitForSelector('[data-testid="approve-merge-btn"]', { timeout: 20_000 });

  // Trigger a pending RUN_COMMAND approval via gatewayRequestAction
  await page.evaluate(async () => {
    const tree = await window.governance.getWorkspaceTree();
    if (!tree.ok || tree.projects.length === 0 || tree.sessions.length === 0) {
      throw new Error('Missing project or session for pending approval');
    }
    const targetProj = tree.projects.find((p) => p.name === 'daily-proj') ?? tree.projects[0];
    const targetSess = tree.sessions.find((s) => s.projectId === targetProj.projectId) ?? tree.sessions[0];
    await window.governance.gatewayRequestAction({
      kind: 'RUN_COMMAND',
      projectId: targetProj.projectId,
      sessionId: targetSess.sessionId,
      executable: 'cmd.exe',
      args: ['/c', 'echo', 't52-check'],
    });
  });

  await page.click('[data-testid="nav-work"]');
  await page.waitForSelector('[data-testid="work-panel"]', { timeout: 10_000 });
  await page.click('[data-testid="refresh-evidence-btn"]');
  await page.waitForSelector('[data-testid="approval-card"]', { timeout: 10_000 });
  await page.waitForSelector('[data-testid="evidence-row"]', { timeout: 10_000 });
  await page.waitForSelector('[data-testid="approve-merge-btn"]', { timeout: 10_000 });
  assert.equal(await page.locator('[data-testid="kill-switch-btn"]').isVisible(), true);
  await page.screenshot({ path: path.join(screenshotsDir, '05-work.png') });

  // 6. Logs panel verification inside Workspace (no screenshot)
  await page.click('[data-testid="nav-workspace"]');
  await page.click('[data-testid="open-logs-btn"]');
  await page.waitForSelector('[data-testid="event-log-panel"]', { timeout: 10_000 });
});

test('T52S: Custom public URL validation/persistence and hiding underscore-prefixed folders in sidebar', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t52s-ui-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const mcpDataDir = path.join(tempRoot, 'mcp-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const visibleProj = path.join(projectsRoot, 'real-app');
  const hiddenDir = path.join(projectsRoot, '_scratch');
  fs.mkdirSync(visibleProj, { recursive: true });
  fs.mkdirSync(hiddenDir, { recursive: true });
  initGitRepo(visibleProj);

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const launchEnv = {
    ...process.env,
    GOVERNANCE_DATA_DIR: appDataDir,
    GOVERNANCE_MCP_DATA_DIR: mcpDataDir,
    GOVERNANCE_BRIDGE_DIR: bridgeDir,
    GOVERNANCE_PROJECTS_ROOT: projectsRoot,
    GOVERNANCE_HEADLESS: '1',
  };

  const app1 = await electron.launch({ executablePath: electronExecutable, args: [appMain], env: launchEnv });
  let app2: Awaited<ReturnType<typeof electron.launch>> | null = null;
  t.after(async () => {
    for (const a of [app1, app2]) {
      if (!a) continue;
      await Promise.race([a.close().catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
      try {
        a.process()?.kill();
      } catch {
        // already exited
      }
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // best-effort temp cleanup
    }
  });

  const page1 = await app1.firstWindow();
  await page1.waitForSelector('[data-testid="project-branch-real-app"]', { timeout: 15_000 });
  // _scratch is hidden by default in left sidebar
  assert.equal(await page1.locator('[data-testid="project-branch-_scratch"]').count(), 0);
  await page1.click('[data-testid="toggle-hidden-projects-btn"]');
  await page1.waitForSelector('[data-testid="project-branch-_scratch"]', { timeout: 5_000 });

  // Custom public URL validation & persistence
  await page1.click('[data-testid="nav-connections"]');
  await page1.waitForSelector('[data-testid="connections-panel"]', { timeout: 10_000 });
  const startMcpRes = await page1.evaluate(() => window.governance.connectionStartMcp({ port: 0 }));
  assert.equal(startMcpRes.ok, true);
  await page1.click('[data-testid="connection-mode-custom"]');
  await page1.fill('[data-testid="custom-public-url-input"]', 'http://insecure.local');
  await page1.click('[data-testid="save-custom-public-url-btn"]');
  await page1.waitForSelector('[data-testid="custom-public-url-error"]', { timeout: 5_000 });

  await page1.fill('[data-testid="custom-public-url-input"]', 'https://demo-owner.tailnet.ts.net/');
  await page1.click('[data-testid="save-custom-public-url-btn"]');
  await page1.waitForFunction(
    () => (document.querySelector('[data-testid="mcp-url-display"]')?.textContent ?? '').includes('https://demo-owner.tailnet.ts.net/mcp'),
    undefined,
    { timeout: 10_000 },
  );
  assert.equal(await page1.locator('[data-testid="copy-mcp-url-btn"]').isDisabled(), false);
  await app1.close();

  // Re-launch and verify custom public URL persisted in SQLite
  app2 = await electron.launch({ executablePath: electronExecutable, args: [appMain], env: launchEnv });
  const page2 = await app2.firstWindow();
  await page2.waitForSelector('[data-testid="project-branch-real-app"]', { timeout: 15_000 });
  const persisted = await page2.evaluate(() => window.governance.connectionGetStatus());
  assert.equal(persisted.ok, true);
  if (persisted.ok) {
    assert.equal(persisted.publicUrlMode, 'CUSTOM_PUBLIC_URL');
    assert.equal(persisted.customPublicBaseUrl, 'https://demo-owner.tailnet.ts.net');
    assert.equal(persisted.mcpEndpointUrl, 'https://demo-owner.tailnet.ts.net/mcp');
  }
});

test('T52S-Tailscale: Primary Tailscale Funnel foreground lifecycle, Vietnamese guidance, OAuth 200 readiness, and Kill Switch termination', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t52s-ts-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const mcpDataDir = path.join(tempRoot, 'mcp-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'ts-proj');
  fs.mkdirSync(projDir, { recursive: true });
  initGitRepo(projDir);

  let probeStatus = 503;
  const probeServer = http.createServer((req, res) => {
    if (req.url === '/.well-known/oauth-authorization-server') {
      res.writeHead(probeStatus, { 'Content-Type': 'application/json' });
      res.end(probeStatus === 200 ? JSON.stringify({ issuer: 'https://owner-pc.tailnet.ts.net' }) : '{}');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => probeServer.listen(0, '127.0.0.1', () => resolve()));
  const probeAddr = probeServer.address();
  if (!probeAddr || typeof probeAddr === 'string') throw new Error('Failed to bind probe server');
  const probeBaseUrl = `http://127.0.0.1:${probeAddr.port}`;

  const spawnRecordPath = path.join(tempRoot, 'tailscale-spawn.json');
  const fakeTailscaleOk = path.join(tempRoot, 'fake-tailscale-ok.mjs');
  fs.writeFileSync(
    fakeTailscaleOk,
    `import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(spawnRecordPath)}, JSON.stringify({ pid: process.pid, args: process.argv.slice(2) }));
console.log('Available on the internet:\\nhttps://owner-pc.tailnet.ts.net/\\n|-- proxy http://127.0.0.1:' + (process.argv[3] || '3871'));
setInterval(() => {}, 1000);
`,
    'utf8',
  );

  const fakeTailscaleLoggedOut = path.join(tempRoot, 'fake-tailscale-loggedout.mjs');
  fs.writeFileSync(
    fakeTailscaleLoggedOut,
    `console.error('Logged out. Run tailscale up to log in.'); process.exit(1);\n`,
    'utf8',
  );

  const appMain = path.resolve('apps/desktop/dist/main/index.js');

  // 1. Verify Vietnamese guidance when tailscale is logged out
  const appErr = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: path.join(tempRoot, 'app-data-err'),
      GOVERNANCE_MCP_DATA_DIR: path.join(tempRoot, 'mcp-data-err'),
      GOVERNANCE_BRIDGE_DIR: path.join(tempRoot, 'bridge-err'),
      GOVERNANCE_PROJECTS_ROOT: projectsRoot,
      GOVERNANCE_TAILSCALE_BIN: fakeTailscaleLoggedOut,
      GOVERNANCE_HEADLESS: '1',
    },
  });
  t.after(async () => {
    await Promise.race([appErr.close().catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
    try {
      appErr.process()?.kill();
    } catch {
      // ignore
    }
  });

  const pageErr = await appErr.firstWindow();
  await pageErr.waitForSelector('[data-testid="nav-connections"]', { timeout: 15_000 });
  await pageErr.click('[data-testid="nav-connections"]');
  await pageErr.waitForSelector('[data-testid="connections-panel"]', { timeout: 10_000 });
  const startMcpErr = await pageErr.evaluate(() => window.governance.connectionStartMcp({ port: 0 }));
  assert.equal(startMcpErr.ok, true);
  await pageErr.click('[data-testid="refresh-connection-btn"]');
  await pageErr.waitForFunction(
    () => !(document.querySelector('[data-testid="toggle-tunnel-btn"]') as HTMLButtonElement | null)?.disabled,
    undefined,
    { timeout: 10_000 },
  );
  await pageErr.click('[data-testid="toggle-tunnel-btn"]');
  await pageErr.waitForSelector('[data-testid="tunnel-guidance"]', { timeout: 10_000 });
  const guidanceText = (await pageErr.textContent('[data-testid="tunnel-guidance"]')) ?? '';
  assert.ok(guidanceText.includes('Tailscale chưa đăng nhập'));
  await appErr.close();

  // 2. Verify foreground tailscale funnel <port> (no --bg), OAuth 200 readiness gate, and Kill Switch termination
  const appOk = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: appDataDir,
      GOVERNANCE_MCP_DATA_DIR: mcpDataDir,
      GOVERNANCE_BRIDGE_DIR: bridgeDir,
      GOVERNANCE_PROJECTS_ROOT: projectsRoot,
      GOVERNANCE_TAILSCALE_BIN: fakeTailscaleOk,
      GOVERNANCE_TUNNEL_PROBE_BASE_URL: probeBaseUrl,
      GOVERNANCE_TUNNEL_DNS_INITIAL_DELAY_MS: '200',
      GOVERNANCE_TUNNEL_DNS_POLL_INTERVAL_MS: '150',
      GOVERNANCE_HEADLESS: '1',
    },
  });
  t.after(async () => {
    await Promise.race([appOk.close().catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
    try {
      appOk.process()?.kill();
    } catch {
      // ignore
    }
    await new Promise<void>((resolve) => {
      probeServer.closeAllConnections?.();
      probeServer.close(() => resolve());
    }).catch(() => {});
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  });

  const pageOk = await appOk.firstWindow();
  await pageOk.waitForSelector('[data-testid="nav-connections"]', { timeout: 15_000 });
  await pageOk.click('[data-testid="nav-connections"]');
  await pageOk.waitForSelector('[data-testid="connections-panel"]', { timeout: 10_000 });
  const startMcpOk = await pageOk.evaluate(() => window.governance.connectionStartMcp({ port: 0 }));
  assert.equal(startMcpOk.ok, true);
  await pageOk.click('[data-testid="refresh-connection-btn"]');
  await pageOk.waitForFunction(
    () => !(document.querySelector('[data-testid="toggle-tunnel-btn"]') as HTMLButtonElement | null)?.disabled,
    undefined,
    { timeout: 10_000 },
  );

  await pageOk.click('[data-testid="toggle-tunnel-btn"]');
  await pageOk.waitForFunction(
    () => (document.querySelector('[data-testid="tunnel-dns-status"]')?.textContent ?? '').includes('Đang chờ DNS'),
    undefined,
    { timeout: 10_000 },
  );
  assert.equal(await pageOk.locator('[data-testid="copy-mcp-url-btn"]').isDisabled(), true);

  const spawnMeta = JSON.parse(fs.readFileSync(spawnRecordPath, 'utf8')) as { pid: number; args: string[] };
  assert.equal(spawnMeta.args[0], 'funnel');
  assert.ok(/^\d+$/.test(spawnMeta.args[1] ?? ''));
  assert.equal(spawnMeta.args.includes('--bg'), false);

  probeStatus = 200;
  await pageOk.waitForFunction(
    () => (document.querySelector('[data-testid="tunnel-dns-status"]')?.textContent ?? '').includes('Sẵn sàng'),
    undefined,
    { timeout: 10_000 },
  );
  assert.equal(await pageOk.locator('[data-testid="copy-mcp-url-btn"]').isDisabled(), false);
  const readyStatus = await pageOk.evaluate(() => window.governance.connectionGetStatus());
  assert.equal(readyStatus.ok, true);
  if (readyStatus.ok) {
    assert.equal(readyStatus.activeTunnelKind, 'TAILSCALE_FUNNEL');
    assert.equal(readyStatus.mcpEndpointUrl, 'https://owner-pc.tailnet.ts.net/mcp');
  }

  // Kill Switch must immediately stop the foreground tailscale funnel process
  await pageOk.click('[data-testid="kill-switch-btn"]');
  await pageOk.waitForFunction(
    () => (document.querySelector('[data-testid="toggle-tunnel-btn"]')?.textContent ?? '').includes('Bật Tailscale Funnel'),
    undefined,
    { timeout: 10_000 },
  );
  let alive = true;
  for (let i = 0; i < 20; i++) {
    try {
      process.kill(spawnMeta.pid, 0);
      await new Promise((r) => setTimeout(r, 100));
    } catch {
      alive = false;
      break;
    }
  }
  assert.equal(alive, false);

  // T52T-4: Resetting Kill Switch must NOT auto-restart tunnel and must display "Vào Kết nối để bật lại"
  await appOk.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
  await pageOk.click('[data-testid="kill-switch-btn"]');
  await pageOk.waitForFunction(
    () => (document.querySelector('[data-testid="kill-switch-btn"]')?.textContent ?? '').includes('Dừng khẩn cấp'),
    undefined,
    { timeout: 10_000 },
  );
  await new Promise((r) => setTimeout(r, 300));
  const afterResetStatus = await pageOk.evaluate(() => window.governance.connectionGetStatus());
  assert.equal(afterResetStatus.ok, true);
  if (afterResetStatus.ok) {
    assert.equal(afterResetStatus.tunnelRunning, false);
    assert.equal((afterResetStatus as { tunnelStoppedByKillSwitch?: boolean }).tunnelStoppedByKillSwitch, true);
  }
  const noticeText = (await pageOk.textContent('[data-testid="tunnel-killswitch-notice"]')) ?? '';
  assert.ok(noticeText.includes('Vào Kết nối để bật lại'));
});
