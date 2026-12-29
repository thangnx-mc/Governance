import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';
import { assertDataDirOutsideProjectsRoot } from '../src/shared/data-dir-guard.ts';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

test('T30: Electron 45 launches directly into workspace, runs core+node:sqlite in utilityProcess, isolates dataDir, and enforces sandboxed Zod IPC', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t30-e2e-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  fs.mkdirSync(tempProjectsRoot, { recursive: true });

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const electronApp = await electron.launch({
    executablePath: electronExecutable,
    args: [appMain],
    env: {
      ...process.env,
      GOVERNANCE_DATA_DIR: tempDataDir,
      GOVERNANCE_PROJECTS_ROOT: tempProjectsRoot,
      GOVERNANCE_HEADLESS: '1',
    },
  });

  t.after(async () => {
    await electronApp.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const page = await electronApp.firstWindow();
  await page.waitForSelector('[data-testid="workspace-shell"]', { timeout: 15_000 });

  // T30-1: Direct workspace launch without login + sandboxed renderer
  const sandboxCheck = await page.evaluate(() => ({
    hasRequire: typeof (window as unknown as { require?: unknown }).require !== 'undefined',
    hasProcess: typeof (window as unknown as { process?: unknown }).process !== 'undefined',
    hasBridge: typeof (window as unknown as { governance?: unknown }).governance === 'object',
  }));
  assert.deepEqual(sandboxCheck, {
    hasRequire: false,
    hasProcess: false,
    hasBridge: true,
  });

  // T30-2: Core in utilityProcess + node:sqlite works + dataDir isolated outside projectsRoot
  await page.waitForFunction(
    () => document.querySelector('[data-testid="core-sqlite-status"]')?.textContent?.includes('ONLINE'),
    undefined,
    { timeout: 15_000 },
  );

  const pingRes = await page.evaluate(async () => {
    return (window as unknown as { governance: { pingCore: (r: unknown) => Promise<unknown> } }).governance.pingCore({
      nonce: 't30-e2e',
    });
  });
  assert.deepEqual(pingRes, {
    id: (pingRes as { id?: string }).id,
    ok: true,
    nonce: 't30-e2e',
    inUtilityProcess: true,
    sqliteSchemaVersion: 1,
    dataDir: path.resolve(tempDataDir),
  });

  assert.equal(fs.existsSync(path.join(tempDataDir, 'governance.db')), true);
  assert.deepEqual(fs.readdirSync(tempProjectsRoot), []);

  // T30-3 (Negative): Malformed IPC payload fails closed + dataDir inside projectsRoot rejected
  const invalidIpc = await page.evaluate(async () => {
    return (window as unknown as { governance: { pingCore: (r: unknown) => Promise<unknown> } }).governance.pingCore({
      nonce: 123,
      extra: 'bad',
    });
  });
  assert.equal((invalidIpc as { ok: boolean; code: string }).ok, false);
  assert.equal((invalidIpc as { ok: boolean; code: string }).code, 'INVALID_IPC_PAYLOAD');

  const overlapRes = await page.evaluate(async (dir: string) => {
    return (
      window as unknown as { governance: { setProjectsRoot: (r: unknown) => Promise<unknown> } }
    ).governance.setProjectsRoot({ projectsRootDir: dir });
  }, path.dirname(tempDataDir));
  assert.equal((overlapRes as { ok: boolean; code: string }).ok, false);
  assert.equal((overlapRes as { ok: boolean; code: string }).code, 'DATA_DIR_INSIDE_PROJECTS_ROOT');

  assert.throws(
    () => assertDataDirOutsideProjectsRoot(tempDataDir, path.join(tempDataDir, 'sub')),
    /PROJECTS_ROOT_INSIDE_DATA_DIR/,
  );
});
