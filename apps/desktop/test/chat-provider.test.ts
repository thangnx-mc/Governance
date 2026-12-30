import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

test('T33: Chat streams via FakeProviderAdapter, persists across reload, cancels via Stop, hides model selector on main screen, and registers plan-only agy', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t33-e2e-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  fs.mkdirSync(path.join(tempProjectsRoot, 'chat-proj'), { recursive: true });

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  let app1: Awaited<ReturnType<typeof electron.launch>> | null = null;
  let app2: Awaited<ReturnType<typeof electron.launch>> | null = null;

  t.after(async () => {
    await app1?.close().catch(() => {});
    await app2?.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  app1 = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: tempDataDir,
      GOVERNANCE_PROJECTS_ROOT: tempProjectsRoot,
      GOVERNANCE_ENABLE_FAKE_ADAPTER: '1',
      GOVERNANCE_TEST_FAKE_CHUNK_DELAY_MS: '600',
      GOVERNANCE_HEADLESS: '1',
    },
  });

  const page1 = await app1.firstWindow();
  await page1.waitForSelector('[data-testid="project-branch-chat-proj"]', { timeout: 15_000 });
  await page1.evaluate(() =>
    window.governance.updateGlobalSettings({
      activeProviderId: 'fake',
      roleBindings: { ORCHESTRATOR: 'antigravity-cli', EXECUTOR: 'fake' },
    }),
  );

  // Verify antigravity-cli (agy) is registered with strict plan-only capabilities
  const providersRes = await page1.evaluate(() => window.governance.listRegisteredProviders());
  assert.equal(providersRes.ok, true);
  if (!providersRes.ok) throw new Error('expected ok');
  const agy = providersRes.providers.find((p) => p.adapterId === 'antigravity-cli');
  assert.ok(agy, 'antigravity-cli must be registered');
  assert.equal(agy.capabilities.toolCalling, false);
  assert.equal(agy.capabilities.fileEdit, false);
  assert.equal(agy.capabilities.shellExec, false);
  assert.equal(agy.capabilities.mcpClient, false);

  const tree = await page1.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const projId = tree.projects[0]!.projectId;

  const created = await page1.evaluate(
    (projectId: string) =>
      window.governance.createRootSession({
        projectId,
        title: 'Main Chat',
        role: 'ORCHESTRATOR',
      }),
    projId,
  );
  if (!created.ok) throw new Error('expected ok');
  const sessionId = created.session.sessionId;

  await page1.click('[data-testid="refresh-projects-btn"]');
  await page1.waitForSelector(`[data-testid="session-item-${sessionId}"]`);
  await page1.click(`[data-testid="session-item-${sessionId}"]`);
  await page1.waitForSelector('[data-testid="chat-panel"]');

  // REQ-PRD-002: No provider/model selection card on primary chat screen
  assert.equal(await page1.locator('[data-testid="settings-provider-select"]').count(), 0);
  assert.equal(await page1.locator('[data-testid="settings-model-input"]').count(), 0);

  // 1. Send a normal streaming turn and wait for COMPLETED
  await page1.fill('[data-testid="chat-input"]', 'Hello Governance');
  await page1.click('[data-testid="chat-send-btn"]');
  await page1.waitForSelector('[data-testid="chat-msg-assistant"][data-status="COMPLETED"]', {
    timeout: 15_000,
  });
  const firstText = await page1.locator('[data-testid="chat-msg-assistant"]').first().innerText();
  assert.match(firstText, /Hello Governance/);
  assert.match(firstText, /chunk 3/);

  // 2. Send a second turn and click Stop mid-stream -> CANCELLED
  await page1.fill('[data-testid="chat-input"]', 'Interrupt me');
  await page1.click('[data-testid="chat-send-btn"]');
  await page1.waitForFunction(
    () => {
      const els = document.querySelectorAll('[data-testid="chat-msg-assistant"]');
      const last = els[els.length - 1];
      return Boolean(last && last.getAttribute('data-status') === 'STREAMING');
    },
    undefined,
    { timeout: 10_000 },
  );
  await page1.click('[data-testid="chat-stop-btn"]');
  await page1.waitForFunction(
    () => {
      const els = document.querySelectorAll('[data-testid="chat-msg-assistant"]');
      const last = els[els.length - 1];
      return Boolean(last && last.getAttribute('data-status') === 'CANCELLED');
    },
    undefined,
    { timeout: 10_000 },
  );

  await app1.close();
  app1 = null;

  // 3. Restart app and verify persisted messages
  app2 = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: tempDataDir,
      GOVERNANCE_PROJECTS_ROOT: tempProjectsRoot,
      GOVERNANCE_ENABLE_FAKE_ADAPTER: '1',
      GOVERNANCE_HEADLESS: '1',
    },
  });
  const page2 = await app2.firstWindow();
  await page2.waitForSelector(`[data-testid="session-item-${sessionId}"]`, { timeout: 15_000 });
  await page2.click(`[data-testid="session-item-${sessionId}"]`);
  await page2.waitForSelector('[data-testid="chat-msg-assistant"]', { timeout: 10_000 });

  const msgsAfterRestart = await page2.evaluate(
    (sid: string) => window.governance.getSessionMessages({ sessionId: sid }),
    sessionId,
  );
  assert.equal(msgsAfterRestart.ok, true);
  if (!msgsAfterRestart.ok) throw new Error('expected ok');
  assert.equal(msgsAfterRestart.messages.length, 4);
  assert.equal(msgsAfterRestart.messages[1]!.status, 'COMPLETED');
  assert.equal(msgsAfterRestart.messages[3]!.status, 'CANCELLED');
});
