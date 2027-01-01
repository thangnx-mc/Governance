import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';
import {
  buildProviderBaseUrlChangeDialogOptions,
  DENY_BUTTON_LABEL,
} from '../src/shared/approval-dialogs.ts';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

test('T75-3: buildProviderBaseUrlChangeDialogOptions defaults to Từ chối and explains key/chat destination', () => {
  const opts = buildProviderBaseUrlChangeDialogOptions({
    providerId: 'openai-compatible',
    previousBaseUrl: 'http://127.0.0.1:11434',
    nextBaseUrl: 'https://api.example.com',
    nextHost: 'api.example.com',
  });
  assert.equal(opts.type, 'warning');
  assert.equal(opts.buttons[1], DENY_BUTTON_LABEL);
  assert.equal(opts.defaultId, 1);
  assert.equal(opts.cancelId, 1);
  assert.equal(opts.noLink, true);
  assert.ok(opts.detail.includes('https://api.example.com'));
  assert.ok(opts.detail.includes('API key') || opts.detail.includes('key'));
  assert.ok(opts.detail.includes('chat'));
});

test('T75-4: Host change requires native approval, rejects non-loopback http, invalidates old host key, and applies UI polish', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t75-e2e-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const mcpDataDir = path.join(tempRoot, 'mcp-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 't75-proj');
  fs.mkdirSync(projDir, { recursive: true });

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
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  // Start with dialog returning 1 (Từ chối) for host-change dialogs, 0 for others
  await app.evaluate(({ dialog }, pickedRoot: string) => {
    const g = globalThis as unknown as {
      __t75AllowHostChange?: boolean;
      __t75Dialogs?: Array<Record<string, unknown>>;
    };
    g.__t75AllowHostChange = false;
    g.__t75Dialogs = [];
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const opts = (args.length === 2 ? args[1] : args[0]) as Record<string, unknown>;
      g.__t75Dialogs!.push(opts);
      const title = String(opts?.title ?? '');
      if (title.includes('Đổi máy chủ Provider')) {
        return { response: g.__t75AllowHostChange ? 0 : 1, checkboxChecked: false };
      }
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [pickedRoot] })) as typeof dialog.showOpenDialog;
  }, projectsRoot);

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="empty-pick-projects-root-btn"]');
  await page.click('[data-testid="empty-pick-projects-root-btn"]');
  await page.waitForSelector('[data-testid="project-branch-t75-proj"]');

  // 1. Non-loopback http:// must be rejected fail-closed
  const badHttpRes = await page.evaluate(() =>
    window.governance.updateGlobalSettings({
      providerConfigs: { 'openai-compatible': { baseUrl: 'http://evil.example.com', model: 'gpt-4o' } },
    }),
  );
  assert.equal(badHttpRes.ok, false);
  if (!badHttpRes.ok) assert.equal(badHttpRes.code, 'INVALID_PROVIDER_BASE_URL');

  // 2. Host change denied by Owner (default Từ chối) -> OWNER_DIALOG_CANCELLED & baseUrl unchanged
  const denyHostRes = await page.evaluate(() =>
    window.governance.updateGlobalSettings({
      providerConfigs: { 'openai-compatible': { baseUrl: 'https://host-a.example.com', model: 'gpt-4o' } },
    }),
  );
  assert.equal(denyHostRes.ok, false);
  if (!denyHostRes.ok) assert.equal(denyHostRes.code, 'OWNER_DIALOG_CANCELLED');

  // 3. Approve host change to Host A -> save API key -> verify configured
  await app.evaluate(() => {
    (globalThis as unknown as { __t75AllowHostChange?: boolean }).__t75AllowHostChange = true;
  });
  const okHostA = await page.evaluate(() =>
    window.governance.updateGlobalSettings({
      providerConfigs: { 'openai-compatible': { baseUrl: 'http://127.0.0.1:18001', model: 'qwen2.5-coder:7b' } },
    }),
  );
  assert.equal(okHostA.ok, true);

  const saveKeyRes = await page.evaluate(() =>
    window.governance.saveProviderSecret({ providerId: 'openai-compatible', apiKey: 'sk-host-a-only' }),
  );
  assert.equal(saveKeyRes.ok, true);
  const settingsAfterKey = await page.evaluate(() => window.governance.getSettings());
  assert.equal(settingsAfterKey.ok, true);
  if (settingsAfterKey.ok) {
    assert.equal(
      settingsAfterKey.providerSecrets.find((s) => s.providerId === 'openai-compatible')?.configured,
      true,
    );
  }

  // 4. Change host to Host B -> previously saved key MUST be invalidated and require re-entry
  const okHostB = await page.evaluate(() =>
    window.governance.updateGlobalSettings({
      providerConfigs: { 'openai-compatible': { baseUrl: 'http://127.0.0.1:18002', model: 'qwen2.5-coder:7b' } },
    }),
  );
  assert.equal(okHostB.ok, true);
  if (okHostB.ok) {
    assert.equal(
      okHostB.providerSecrets.find((s) => s.providerId === 'openai-compatible')?.configured,
      false,
      'Old host API key must be invalidated after host change',
    );
  }

  // 5. UI polish: session indentation & neutral Tắt MCP Server button
  await page.click('[data-testid="new-chat-btn"]');
  await page.waitForSelector('[data-testid="chat-panel"]');
  const sessionPad = await page.locator('.session-row').first().evaluate((el) => getComputedStyle(el).paddingLeft);
  assert.ok(Number.parseFloat(sessionPad) >= 12, `Expected session row indented >= 12px, got ${sessionPad}`);

  await page.click('[data-testid="nav-connections"]');
  await page.waitForSelector('[data-testid="toggle-mcp-btn"]');
  await page.click('[data-testid="toggle-mcp-btn"]');
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="toggle-mcp-btn"]')?.textContent ?? '').includes('Tắt MCP Server'),
    undefined,
    { timeout: 10_000 },
  );
  const stopMcpClass = await page.getAttribute('[data-testid="toggle-mcp-btn"]', 'class');
  assert.equal((stopMcpClass ?? '').includes('kill-btn'), false, 'Tắt MCP Server must use neutral style, not red kill-btn');
  await page.click('[data-testid="toggle-mcp-btn"]');
});
