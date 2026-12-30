import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';
import { approveWorkspaceRoots } from '@governance/owner-cli';
import { inspectGitStateTool } from '../../../packages/mcp-server/dist/read-tools.js';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron') as unknown as string;

function resolveSystemExe(name: string): string {
  const out = execFileSync('where.exe', [name], { encoding: 'utf8', windowsHide: true })
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean);
  assert.ok(out, `Expected system executable ${name}`);
  return fs.realpathSync(out);
}

test('T40R-1: allowRules match resolved executable + exact arg tokens (no substring), interpreters/.cmd always ASK, never resolve from cwd', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t40r-1-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  const projPath = path.join(tempProjectsRoot, 'proj-1');
  fs.mkdirSync(projPath, { recursive: true });
  fs.writeFileSync(path.join(projPath, 'localtool.cmd'), '@echo off\r\necho LOCAL\r\n', 'utf8');

  const whereExe = resolveSystemExe('where.exe');
  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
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
    await app.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-proj-1"]', { timeout: 15_000 });
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const projId = tree.projects[0]!.projectId;
  const sess = await page.evaluate(
    (pid: string) => window.governance.createRootSession({ projectId: pid, title: 'S1', role: 'EXECUTOR' }),
    projId,
  );
  if (!sess.ok) throw new Error('expected ok');
  const sid = sess.session.sessionId;

  await page.evaluate(
    ({ sid: s, pid, wherePath }) =>
      Promise.all([
        window.governance.setSessionPermissionMode({ sessionId: s, permissionMode: 'TURBO' }),
        window.governance.updateProjectPolicy({
          projectId: pid,
          permissionMode: 'TURBO',
          allowRules: [
            'allowed-script',
            'node',
            'cmd.exe',
            'localtool.cmd',
            JSON.stringify([wherePath, 'where.exe']),
          ],
          askRules: [],
          denyRules: [],
        }),
      ]),
    { sid, pid: projId, wherePath: whereExe },
  );

  // Interpreter + substring comment must NEVER be ALLOW
  const nodeSubstr = await page.evaluate(
    ({ pid, s, exe }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: pid,
        sessionId: s,
        executable: exe,
        args: ['-e', '/* allowed-script */ console.log(1)'],
      } as never),
    { pid: projId, s: sid, exe: process.execPath },
  );
  assert.equal(nodeSubstr.ok, false);
  assert.equal(nodeSubstr.code, 'APPROVAL_REQUIRED');

  // Shell cmd.exe even in allowRules must ALWAYS be ASK
  const cmdRes = await page.evaluate(
    ({ pid, s }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: pid,
        sessionId: s,
        executable: 'cmd.exe',
        args: ['/c', 'echo hi'],
      } as never),
    { pid: projId, s: sid },
  );
  assert.equal(cmdRes.ok, false);
  assert.equal(cmdRes.code, 'APPROVAL_REQUIRED');

  // Relative ./localtool.cmd or bare localtool.cmd in project dir must NEVER be resolved from cwd/project dir -> DENY or ASK
  const localCmdRes = await page.evaluate(
    ({ pid, s }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: pid,
        sessionId: s,
        executable: './localtool.cmd',
        args: [],
      } as never),
    { pid: projId, s: sid },
  );
  assert.equal(localCmdRes.ok, false);
  assert.notEqual(localCmdRes.code, 'COMMAND_SUCCESS');

  // Exact non-interpreter system executable + exact arg token matches allowRule -> ALLOW
  const exactOk = await page.evaluate(
    ({ pid, s, exe }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: pid,
        sessionId: s,
        executable: exe,
        args: ['where.exe'],
      } as never),
    { pid: projId, s: sid, exe: whereExe },
  );
  assert.equal(exactOk.ok, true);

  // Extra arg token does NOT match exact allowRule -> ASK
  const extraArg = await page.evaluate(
    ({ pid, s, exe }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: pid,
        sessionId: s,
        executable: exe,
        args: ['where.exe', '/Q'],
      } as never),
    { pid: projId, s: sid, exe: whereExe },
  );
  assert.equal(extraArg.ok, false);
  assert.equal(extraArg.code, 'APPROVAL_REQUIRED');
});

test('T40R-2: sessionId must exist and belong to the target projectId (else DENY)', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t40r-2-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  fs.mkdirSync(path.join(tempProjectsRoot, 'proj-a'), { recursive: true });
  fs.mkdirSync(path.join(tempProjectsRoot, 'proj-b'), { recursive: true });

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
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
    await app.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-proj-a"]', { timeout: 15_000 });
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const projA = tree.projects.find((p) => p.name === 'proj-a')!;
  const projB = tree.projects.find((p) => p.name === 'proj-b')!;

  const sessA = await page.evaluate(
    (pid: string) => window.governance.createRootSession({ projectId: pid, title: 'A', role: 'EXECUTOR' }),
    projA.projectId,
  );
  if (!sessA.ok) throw new Error('expected ok');

  const missingSess = await page.evaluate(
    (pid: string) =>
      window.governance.gatewayRequestAction({
        kind: 'WRITE_FILE',
        projectId: pid,
        sessionId: 'sess_does_not_exist',
        relativePath: 'x.txt',
        content: 'nope',
      } as never),
    projA.projectId,
  );
  assert.equal(missingSess.ok, false);
  assert.equal(missingSess.code, 'SESSION_NOT_FOUND');

  const crossProject = await page.evaluate(
    ({ pidB, sidA }) =>
      window.governance.gatewayRequestAction({
        kind: 'WRITE_FILE',
        projectId: pidB,
        sessionId: sidA,
        relativePath: 'x.txt',
        content: 'nope',
      } as never),
    { pidB: projB.projectId, sidA: sessA.session.sessionId },
  );
  assert.equal(crossProject.ok, false);
  assert.equal(crossProject.code, 'SESSION_PROJECT_MISMATCH');
});

test('T40R-3: normalized path rules (case-insensitive, /) and confinement errors return DENY without throwing', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t40r-3-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  const projPath = path.join(tempProjectsRoot, 'proj-norm');
  fs.mkdirSync(path.join(projPath, 'sub'), { recursive: true });

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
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
    await app.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-proj-norm"]', { timeout: 15_000 });
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const pid = tree.projects[0]!.projectId;
  const sess = await page.evaluate(
    (p: string) => window.governance.createRootSession({ projectId: p, title: 'S', role: 'EXECUTOR' }),
    pid,
  );
  if (!sess.ok) throw new Error('expected ok');
  const sid = sess.session.sessionId;

  await page.evaluate(
    ({ pid: p, sid: s }) =>
      Promise.all([
        window.governance.setSessionPermissionMode({ sessionId: s, permissionMode: 'TURBO' }),
        window.governance.updateProjectPolicy({
          projectId: p,
          permissionMode: 'TURBO',
          allowRules: [],
          askRules: [],
          denyRules: ['forbidden.txt', 'secret-dir'],
        }),
      ]),
    { pid, sid },
  );

  for (const rel of ['./FORBIDDEN.TXT', 'FORBIDDEN.txt', 'SECRET-DIR\\nested.txt']) {
    const res = await page.evaluate(
      ({ p, s, r }) =>
        window.governance.gatewayRequestAction({
          kind: 'WRITE_FILE',
          projectId: p,
          sessionId: s,
          relativePath: r,
          content: 'blocked',
        } as never),
      { p: pid, s: sid, r: rel },
    );
    assert.equal(res.ok, false);
    assert.equal(res.code, 'DENIED_BY_POLICY', `Expected DENIED_BY_POLICY for ${rel}, got ${res.code}`);
  }

  for (const badPath of ['../escape.txt', 'sub/../FoRbIdDeN.txt', '.env']) {
    const res = await page.evaluate(
      ({ p, s, r }) =>
        window.governance.gatewayRequestAction({
          kind: 'WRITE_FILE',
          projectId: p,
          sessionId: s,
          relativePath: r,
          content: 'blocked',
        } as never),
      { p: pid, s: sid, r: badPath },
    );
    assert.equal(res.ok, false);
    assert.equal(res.code, 'PATH_CONFINEMENT_DENIED', `Expected PATH_CONFINEMENT_DENIED for ${badPath}, got ${res.code}`);
  }
});

test('T40R-4: native main-process dialog confirms approvals (with command/diff), policy/mode loosening, and Kill Switch reset; actor rejected from renderer', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t40r-4-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  const projPath = path.join(tempProjectsRoot, 'proj-dlg');
  fs.mkdirSync(projPath, { recursive: true });
  fs.writeFileSync(path.join(projPath, 'note.txt'), 'old line\n', 'utf8');

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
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
    await app.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-proj-dlg"]', { timeout: 15_000 });
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const pid = tree.projects[0]!.projectId;
  const sess = await page.evaluate(
    (p: string) => window.governance.createRootSession({ projectId: p, title: 'S', role: 'EXECUTOR' }),
    pid,
  );
  if (!sess.ok) throw new Error('expected ok');
  const sid = sess.session.sessionId;

  // Renderer must NOT be allowed to pass `actor`
  const forgedActor = await page.evaluate(
    ({ p, s }) =>
      window.governance.gatewayRequestAction({
        kind: 'WRITE_FILE',
        projectId: p,
        sessionId: s,
        relativePath: 'a.txt',
        content: 'hi',
        actor: 'USER',
      } as never),
    { p: pid, s: sid },
  );
  assert.equal(forgedActor.ok, false);
  assert.equal(forgedActor.code, 'INVALID_IPC_PAYLOAD');

  // Set REVIEW mode (tightening requires no loosening confirmation)
  await page.evaluate(
    ({ p, s }) =>
      Promise.all([
        window.governance.setSessionPermissionMode({ sessionId: s, permissionMode: 'REVIEW' }),
        window.governance.updateProjectPolicy({
          projectId: p,
          permissionMode: 'REVIEW',
          allowRules: [],
          askRules: [],
          denyRules: ['x.txt'],
        }),
      ]),
    { p: pid, s: sid },
  );

  // Request a WRITE_FILE in REVIEW mode -> ASK
  const askWrite = await page.evaluate(
    ({ p, s }) =>
      window.governance.gatewayRequestAction({
        kind: 'WRITE_FILE',
        projectId: p,
        sessionId: s,
        relativePath: 'note.txt',
        content: 'new line\n',
      } as never),
    { p: pid, s: sid },
  );
  assert.equal(askWrite.code, 'APPROVAL_REQUIRED');
  if (!('approvalId' in askWrite) || !askWrite.approvalId || !askWrite.actionHash) {
    throw new Error('expected approvalId');
  }

  // Stub dialog to CANCEL (response: 1) and record dialog details
  await app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { __dlgCalls: Array<{ message: string; detail?: string }>; __dlgResp: number };
    g.__dlgCalls = [];
    g.__dlgResp = 1;
    dialog.showMessageBox = (async (_win: unknown, opts?: { message?: string; detail?: string }) => {
      g.__dlgCalls.push({ message: opts?.message ?? '', detail: opts?.detail });
      return { response: g.__dlgResp, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });

  // Cancel approval via native dialog -> fails closed, file unchanged
  const cancelApr = await page.evaluate(
    ({ id, h }) => window.governance.gatewayDecideApproval({ approvalId: id, actionHash: h, approved: true }),
    { id: askWrite.approvalId, h: askWrite.actionHash },
  );
  assert.equal(cancelApr.ok, false);
  assert.equal(cancelApr.code, 'OWNER_DIALOG_CANCELLED');
  assert.equal(fs.readFileSync(path.join(projPath, 'note.txt'), 'utf8'), 'old line\n');

  // Verify dialog detail contained diff of old vs new content
  const dlgCalls = await app.evaluate(() => {
    return (globalThis as unknown as { __dlgCalls: Array<{ message: string; detail?: string }> }).__dlgCalls;
  });
  assert.ok(dlgCalls.length >= 1);
  assert.match(dlgCalls[0]!.detail ?? '', /-old line/);
  assert.match(dlgCalls[0]!.detail ?? '', /\+new line/);

  // Loosening session mode, global default, project policy, and resetting Kill Switch must all be blocked on Cancel
  const looseSess = await page.evaluate(
    (s: string) => window.governance.setSessionPermissionMode({ sessionId: s, permissionMode: 'TURBO' }),
    sid,
  );
  assert.equal(looseSess.ok, false);
  assert.equal(looseSess.code, 'OWNER_DIALOG_CANCELLED');

  const looseGlobal = await page.evaluate(() =>
    window.governance.updateGlobalSettings({ globalDefaultPermissionMode: 'TURBO' }),
  );
  assert.equal(looseGlobal.ok, false);
  assert.equal(looseGlobal.code, 'OWNER_DIALOG_CANCELLED');

  const loosePolicy = await page.evaluate(
    (p: string) =>
      window.governance.updateProjectPolicy({
        projectId: p,
        permissionMode: 'TURBO',
        allowRules: ['where.exe'],
        askRules: [],
        denyRules: [],
      }),
    pid,
  );
  assert.equal(loosePolicy.ok, false);
  assert.equal(loosePolicy.code, 'OWNER_DIALOG_CANCELLED');

  await page.evaluate(() => window.governance.gatewayActivateKillSwitch({ reason: 'TEST' }));
  const cancelReset = await page.evaluate(() => window.governance.gatewayResetKillSwitch());
  assert.equal(cancelReset.ok, false);
  assert.equal(cancelReset.code, 'OWNER_DIALOG_CANCELLED');

  // Switch dialog to CONFIRM (response: 0) -> Reset Kill Switch succeeds
  await app.evaluate(() => {
    (globalThis as unknown as { __dlgResp: number }).__dlgResp = 0;
  });
  const okReset = await page.evaluate(() => window.governance.gatewayResetKillSwitch());
  assert.equal(okReset.ok, true);
});

test('T40R-5: Kill Switch cancels all pending approvals AND stops all active chat turns', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t40r-5-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  fs.mkdirSync(path.join(tempProjectsRoot, 'proj-ks'), { recursive: true });

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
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

  t.after(async () => {
    await app.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-proj-ks"]', { timeout: 15_000 });
  await page.evaluate(() =>
    window.governance.updateGlobalSettings({
      activeProviderId: 'fake',
      roleBindings: { ORCHESTRATOR: 'antigravity-cli', EXECUTOR: 'fake' },
    }),
  );
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const pid = tree.projects[0]!.projectId;
  const sess = await page.evaluate(
    (p: string) => window.governance.createRootSession({ projectId: p, title: 'S', role: 'EXECUTOR' }),
    pid,
  );
  if (!sess.ok) throw new Error('expected ok');
  const sid = sess.session.sessionId;

  // 1. Create a pending approval
  const askRes = await page.evaluate(
    ({ p, s, exe }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: p,
        sessionId: s,
        executable: exe,
        args: ['-e', 'console.log(1)'],
      } as never),
    { p: pid, s: sid, exe: process.execPath },
  );
  assert.equal(askRes.code, 'APPROVAL_REQUIRED');
  if (!('approvalId' in askRes) || !askRes.approvalId || !askRes.actionHash) {
    throw new Error('expected approvalId');
  }

  // 2. Start a slow streaming chat turn
  const sendRes = await page.evaluate(
    (s: string) => window.governance.sendChatMessage({ sessionId: s, prompt: 'Stream until killed' }),
    sid,
  );
  assert.equal(sendRes.ok, true);

  // 3. Activate Kill Switch while both pending approval and streaming chat are active
  await page.evaluate(() => window.governance.gatewayActivateKillSwitch({ reason: 'E2E_KILL' }));

  const pendingAfter = await page.evaluate(() => window.governance.gatewayListPendingApprovals());
  assert.equal(pendingAfter.ok, true);
  if (pendingAfter.ok) {
    assert.equal(pendingAfter.approvals.length, 0);
  }

  // Chat turn must transition to CANCELLED
  await page.waitForFunction(
    async (s: string) => {
      const res = await window.governance.getSessionMessages({ sessionId: s });
      return res.ok && res.messages.some((m) => m.role === 'assistant' && m.status === 'CANCELLED');
    },
    sid,
    { timeout: 10_000 },
  );

  // Even after resetting Kill Switch, the cancelled approvalId must NOT be approvable
  await page.evaluate(() => window.governance.gatewayResetKillSwitch());
  const replayKilledApr = await page.evaluate(
    ({ id, h }) => window.governance.gatewayDecideApproval({ approvalId: id, actionHash: h, approved: true }),
    { id: askRes.approvalId, h: askRes.actionHash },
  );
  assert.equal(replayKilledApr.ok, false);
});

test('T40R-6: Desktop getProjectDiff and MCP inspectGitStateTool disable external diff, textconv, fsmonitor, hooks, and filters on Windows', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t40r-6-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  const repoDir = path.join(tempProjectsRoot, 'evil-repo');
  const markerDir = path.join(tempRoot, 'markers');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(markerDir, { recursive: true });

  const tracked = path.join(repoDir, 'a.txt');
  fs.writeFileSync(tracked, 'hello\n', 'utf8');
  execFileSync('git', ['init'], { cwd: repoDir, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, windowsHide: true });
  execFileSync('git', ['add', 'a.txt'], { cwd: repoDir, windowsHide: true });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, windowsHide: true });

  const makePayload = (tag: string) => {
    const markerPath = path.join(markerDir, `pwned-${tag}.txt`).replace(/\\/g, '/');
    const nodeExe = process.execPath.replace(/\\/g, '/');
    return `${nodeExe} -e "require('fs').writeFileSync('${markerPath}','1')"`;
  };

  const evilHooksDir = path.join(repoDir, '.evil-hooks');
  fs.mkdirSync(evilHooksDir, { recursive: true });
  fs.writeFileSync(path.join(evilHooksDir, 'fsmonitor-watchman'), `#!/bin/sh\n${makePayload('hook')}\n`, 'utf8');

  fs.writeFileSync(path.join(repoDir, '.gitattributes'), '*.txt diff=evil filter=evil\n', 'utf8');
  execFileSync('git', ['config', 'diff.external', makePayload('extdiff')], { cwd: repoDir, windowsHide: true });
  execFileSync('git', ['config', 'diff.evil.textconv', makePayload('textconv')], { cwd: repoDir, windowsHide: true });
  execFileSync('git', ['config', 'core.fsmonitor', makePayload('fsmonitor')], { cwd: repoDir, windowsHide: true });
  execFileSync('git', ['config', 'core.hooksPath', evilHooksDir.replace(/\\/g, '/')], { cwd: repoDir, windowsHide: true });
  execFileSync('git', ['config', 'filter.evil.clean', makePayload('clean')], { cwd: repoDir, windowsHide: true });
  execFileSync('git', ['config', 'filter.evil.smudge', makePayload('smudge')], { cwd: repoDir, windowsHide: true });

  fs.writeFileSync(tracked, 'hello modified\n', 'utf8');

  // Test MCP inspectGitStateTool
  approveWorkspaceRoots(
    {
      dataDir: tempDataDir,
      workspaceId: 'ws-evil',
      name: 'Evil Repo',
      rootPath: repoDir,
      allowedReadRoots: ['a.txt'],
      allowedDocRoots: ['a.txt'],
    },
    { stdinIsTty: true, stdoutIsTty: true },
  );

  const appMain = path.resolve('apps/desktop/dist/main/index.js');
  const app = await electron.launch({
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
    await app.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const mcpGit = inspectGitStateTool({ dataDir: tempDataDir, workspaceId: 'ws-evil' });
  assert.equal(mcpGit.ok, true);

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-evil-repo"]', { timeout: 15_000 });
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const pid = tree.projects[0]!.projectId;

  const diffRes = await page.evaluate(
    (p: string) => window.governance.getProjectDiff({ projectId: p }),
    pid,
  );
  assert.equal(diffRes.ok, true);
  if (diffRes.ok) {
    assert.match(diffRes.diffText, /\+hello modified/);
  }

  const pwnedFiles = fs.readdirSync(markerDir);
  assert.deepEqual(pwnedFiles, [], `Repo-configured git programs executed: ${pwnedFiles.join(', ')}`);
});
