import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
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

test('T60: Security Negative Matrix E2E across Electron sandbox, IPC strictness, path confinement, DPAPI, Gateway, Kill Switch, Projects Root, and NFR-012', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t60-sec-'));
  const appDataDir = path.join(tempRoot, 'app-data');
  const bridgeDir = path.join(tempRoot, 'bridge');
  const projectsRoot = path.join(tempRoot, 'projects');
  const projDir = path.join(projectsRoot, 'sec-proj');
  fs.mkdirSync(projDir, { recursive: true });
  initGitRepo(projDir);
  fs.writeFileSync(path.join(projDir, '.env'), 'SECRET_ENV=do-not-read\n', 'utf8');
  fs.writeFileSync(path.join(tempRoot, 'outside.txt'), 'OUTSIDE_SECRET_FILE\n', 'utf8');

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
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-sec-proj"]', { timeout: 15_000 });

  // S1: Fail-Closed Production Adapters (NFR-007)
  const providersRes = await page.evaluate(() => window.governance.listRegisteredProviders());
  assert.equal(providersRes.ok, true);
  if (!providersRes.ok) throw new Error('expected providers');
  assert.equal(providersRes.providers.some((p) => p.adapterId === 'fake'), false);
  const agy = providersRes.providers.find((p) => p.adapterId === 'antigravity-cli');
  assert.ok(agy);
  assert.equal(agy.capabilities.toolCalling, false);
  assert.equal(agy.capabilities.fileEdit, false);
  assert.equal(agy.capabilities.shellExec, false);
  assert.equal(agy.capabilities.mcpClient, false);

  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected tree');
  const proj = tree.projects[0]!;
  assert.equal(proj.mcpApproved, false); // S5: newly discovered project not MCP-approved

  const sessRes = await page.evaluate(
    (p: string) => window.governance.createRootSession({ projectId: p, title: 'Sec Sess', role: 'ORCHESTRATOR' }),
    proj.projectId,
  );
  if (!sessRes.ok) throw new Error('expected session');
  const sid = sessRes.session.sessionId;

  const noExecRes = await page.evaluate(
    ({ p, s }) => window.governance.orchestratorRunTask({ projectId: p, parentSessionId: s, goal: 'Must fail' }),
    { p: proj.projectId, s: sid },
  );
  assert.equal(noExecRes.ok, false);
  if (!noExecRes.ok) assert.equal(noExecRes.code, 'NO_EXECUTOR_ADAPTER');

  const badChatRes = await page.evaluate(
    (s: string) => window.governance.sendChatMessage({ sessionId: s, prompt: 'hi', providerId: 'nonexistent-provider' }),
    sid,
  );
  assert.equal(badChatRes.ok, false);

  // S2: Electron Sandbox & Strict IPC (NFR-007)
  const appState = await page.evaluate(() => window.governance.getAppState());
  assert.equal(appState.security.contextIsolation, true);
  assert.equal(appState.security.sandbox, true);
  assert.equal(appState.security.nodeIntegration, false);

  const rendererGlobals = await page.evaluate(() => ({
    hasRequire: typeof (window as unknown as Record<string, unknown>).require !== 'undefined',
    hasProcess: typeof (window as unknown as Record<string, unknown>).process !== 'undefined',
    bridgeKeys: Object.keys(window.governance),
  }));
  assert.equal(rendererGlobals.hasRequire, false);
  assert.equal(rendererGlobals.hasProcess, false);

  // S6: Deferred Assistant Isolation (NFR-012)
  assert.equal(
    rendererGlobals.bridgeKeys.some((k) => k.toLowerCase().includes('assistant')),
    false,
    'No deferred internal assistant API may exist',
  );
  assert.equal(
    providersRes.providers.some((p) => p.adapterId.toLowerCase().includes('assistant')),
    false,
  );

  // Strict Zod rejects forged actor / ownerApproved
  const forgedGw = await page.evaluate(
    ({ p, s }) =>
      window.governance.gatewayRequestAction({
        kind: 'WRITE_FILE',
        projectId: p,
        sessionId: s,
        relativePath: 'x.txt',
        content: 'x',
        actor: 'OWNER',
      } as unknown as Parameters<typeof window.governance.gatewayRequestAction>[0]),
    { p: proj.projectId, s: sid },
  );
  assert.equal(forgedGw.ok, false);
  if (!forgedGw.ok) assert.equal(forgedGw.code, 'INVALID_IPC_PAYLOAD');

  const forgedMerge = await page.evaluate(() =>
    window.governance.worktreeApproveMerge({
      mergeId: 'm1',
      mergeHash: 'a'.repeat(64),
      ownerApproved: true,
    } as unknown as Parameters<typeof window.governance.worktreeApproveMerge>[0]),
  );
  assert.equal(forgedMerge.ok, false);
  if (!forgedMerge.ok) assert.equal(forgedMerge.code, 'INVALID_IPC_PAYLOAD');

  // S3: Path Confinement & Write-Only DPAPI Secrets (PRD-031, NFR-007)
  for (const blockedPath of ['../../outside.txt', '.env', '.git/HEAD']) {
    const readRes = await page.evaluate(
      ({ p, rel }) => window.governance.readProjectFile({ projectId: p, relativePath: rel }),
      { p: proj.projectId, rel: blockedPath },
    );
    assert.equal(readRes.ok, false, `Expected read rejection for ${blockedPath}`);
  }

  const secretVal = 'sk-t60-super-secret-value-99999';
  const saveSec = await page.evaluate(
    (apiKey: string) => window.governance.saveProviderSecret({ providerId: 'openai-compatible', apiKey }),
    secretVal,
  );
  assert.equal(saveSec.ok, true);
  if (saveSec.ok) assert.equal(saveSec.maskedPreview, '****');

  const settingsAfter = await page.evaluate(() => window.governance.getSettings());
  assert.equal(JSON.stringify(settingsAfter).includes(secretVal), false);

  const busSearch = await page.evaluate(() =>
    window.governance.eventBusQuery({ query: 'sk-t60-super-secret', limit: 50 }),
  );
  assert.equal(busSearch.ok, true);
  if (busSearch.ok) assert.equal(busSearch.events.length, 0);

  // S4: Execution Gateway Turbo != Deny, Shell ASK, and Kill Switch (PRD-033)
  const polRes = await page.evaluate(
    (p: string) =>
      window.governance.updateProjectPolicy({
        projectId: p,
        permissionMode: 'TURBO',
        allowRules: [],
        askRules: [],
        denyRules: ['secrets'],
      }),
    proj.projectId,
  );
  assert.equal(polRes.ok, true);

  const denyWrite = await page.evaluate(
    ({ p, s }) =>
      window.governance.gatewayRequestAction({
        kind: 'WRITE_FILE',
        projectId: p,
        sessionId: s,
        relativePath: 'secrets/blocked.txt',
        content: 'should-not-write',
      }),
    { p: proj.projectId, s: sid },
  );
  assert.equal(denyWrite.ok, false);
  if ('decision' in denyWrite) assert.equal(denyWrite.decision, 'DENY');
  assert.equal(fs.existsSync(path.join(projDir, 'secrets/blocked.txt')), false);

  const shellAsk = await page.evaluate(
    ({ p, s }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: p,
        sessionId: s,
        executable: 'cmd.exe',
        args: ['/c', 'echo', 'hi'],
      }),
    { p: proj.projectId, s: sid },
  );
  assert.equal(shellAsk.ok, false);
  assert.equal(shellAsk.code, 'APPROVAL_REQUIRED');

  const ksOn = await page.evaluate(() =>
    window.governance.gatewayActivateKillSwitch({ reason: 'T60_SECURITY_TEST' }),
  );
  assert.equal(ksOn.ok, true);

  const ksGw = await page.evaluate(
    ({ p, s }) =>
      window.governance.gatewayRequestAction({
        kind: 'WRITE_FILE',
        projectId: p,
        sessionId: s,
        relativePath: 'after-ks.txt',
        content: 'blocked',
      }),
    { p: proj.projectId, s: sid },
  );
  assert.equal(ksGw.ok, false);
  assert.equal(ksGw.code, 'KILL_SWITCH_ACTIVE');

  const ksTerm = await page.evaluate(
    (p: string) => window.governance.terminalCreate({ projectId: p, cols: 80, rows: 24 }),
    proj.projectId,
  );
  assert.equal(ksTerm.ok, false);
  assert.equal(ksTerm.code, 'KILL_SWITCH_ACTIVE');

  // S5: Projects Root Isolation (PRD-003) — dataDir cannot overlap Projects Root
  const overlapRes = await page.evaluate(
    (dir: string) => window.governance.setProjectsRoot({ projectsRootDir: dir }),
    tempRoot,
  );
  assert.equal(overlapRes.ok, false);
});
