import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';
import { approveWorkspaceRoots } from '@governance/owner-cli';
import { buildSafeGitArgs } from '../dist/core-worker/safe-git.js';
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

test('T40S-1: askRules apply to RUN_COMMAND with strict deny > ask > allow precedence', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t40s-1-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  fs.mkdirSync(path.join(tempProjectsRoot, 'proj-1'), { recursive: true });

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
  const pid = tree.projects[0]!.projectId;
  const sess = await page.evaluate(
    (p: string) => window.governance.createRootSession({ projectId: p, title: 'S1', role: 'EXECUTOR' }),
    pid,
  );
  if (!sess.ok) throw new Error('expected ok');
  const sid = sess.session.sessionId;

  // askRules + allowRules in TURBO -> ask > allow -> APPROVAL_REQUIRED
  await page.evaluate(
    ({ p, s, w }) =>
      Promise.all([
        window.governance.setSessionPermissionMode({ sessionId: s, permissionMode: 'TURBO' }),
        window.governance.updateProjectPolicy({
          projectId: p,
          permissionMode: 'TURBO',
          allowRules: [JSON.stringify([w, 'where.exe'])],
          askRules: ['where where.exe'],
          denyRules: [],
        }),
      ]),
    { p: pid, s: sid, w: whereExe },
  );

  const askRes = await page.evaluate(
    ({ p, s, exe }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: p,
        sessionId: s,
        executable: exe,
        args: ['where.exe'],
      }),
    { p: pid, s: sid, exe: whereExe },
  );
  assert.equal(askRes.ok, false);
  assert.equal(askRes.code, 'APPROVAL_REQUIRED');

  // denyRules + askRules + allowRules -> deny > ask > allow -> DENIED_BY_POLICY
  await page.evaluate(
    ({ p, w }) =>
      window.governance.updateProjectPolicy({
        projectId: p,
        permissionMode: 'TURBO',
        allowRules: [JSON.stringify([w, 'where.exe'])],
        askRules: ['where where.exe'],
        denyRules: ['where where.exe'],
      }),
    { p: pid, w: whereExe },
  );

  const denyRes = await page.evaluate(
    ({ p, s, exe }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: p,
        sessionId: s,
        executable: exe,
        args: ['where.exe'],
      }),
    { p: pid, s: sid, exe: whereExe },
  );
  assert.equal(denyRes.ok, false);
  assert.equal(denyRes.code, 'DENIED_BY_POLICY');
});

test('T40S-2: denyRules and askRules ignore .exe/.cmd/.bat/.com & case, match arg prefixes, and block prepended-flag bypasses', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t40s-2-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  fs.mkdirSync(path.join(tempProjectsRoot, 'proj-2'), { recursive: true });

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
  await page.waitForSelector('[data-testid="project-branch-proj-2"]', { timeout: 15_000 });
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const pid = tree.projects[0]!.projectId;
  const sess = await page.evaluate(
    (p: string) => window.governance.createRootSession({ projectId: p, title: 'S2', role: 'EXECUTOR' }),
    pid,
  );
  if (!sess.ok) throw new Error('expected ok');
  const sid = sess.session.sessionId;

  await page.evaluate(
    ({ p, s, w }) =>
      Promise.all([
        window.governance.setSessionPermissionMode({ sessionId: s, permissionMode: 'TURBO' }),
        window.governance.updateProjectPolicy({
          projectId: p,
          permissionMode: 'TURBO',
          allowRules: [
            JSON.stringify([w, '/Q', 'where.exe']),
            JSON.stringify([w, 'where.exe', 'cmd.exe']),
          ],
          askRules: ['where.exe where.exe'],
          denyRules: ['WHERE cmd.exe'],
        }),
      ]),
    { p: pid, s: sid, w: whereExe },
  );

  // Prepended flag /Q must NOT bypass denyRules ('WHERE cmd.exe')
  const bypassDeny = await page.evaluate(
    ({ p, s }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: p,
        sessionId: s,
        executable: 'where',
        args: ['/Q', 'cmd.exe'],
      }),
    { p: pid, s: sid },
  );
  assert.equal(bypassDeny.ok, false);
  assert.equal(bypassDeny.code, 'DENIED_BY_POLICY');

  // Prefix match: 'WHERE cmd.exe' also blocks ['cmd.exe', 'extra']
  const prefixDeny = await page.evaluate(
    ({ p, s, exe }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: p,
        sessionId: s,
        executable: exe,
        args: ['cmd.exe', 'where.exe'],
      }),
    { p: pid, s: sid, exe: whereExe },
  );
  assert.equal(prefixDeny.ok, false);
  assert.equal(prefixDeny.code, 'DENIED_BY_POLICY');

  // Prepended flag /Q must NOT bypass askRules ('where.exe where.exe') even when allowRules allows it
  const bypassAsk = await page.evaluate(
    ({ p, s }) =>
      window.governance.gatewayRequestAction({
        kind: 'RUN_COMMAND',
        projectId: p,
        sessionId: s,
        executable: 'where',
        args: ['/Q', 'where.exe'],
      }),
    { p: pid, s: sid },
  );
  assert.equal(bypassAsk.ok, false);
  assert.equal(bypassAsk.code, 'APPROVAL_REQUIRED');
});

test('T40S-3: safe-git disables filters with spaces/slashes in subsection names and filters loaded via --includes on Windows', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-t40s-3-'));
  const tempDataDir = path.join(tempRoot, 'app-data');
  const tempProjectsRoot = path.join(tempRoot, 'projects-root');
  const repoDir = path.join(tempProjectsRoot, 'inc-repo');
  const markerDir = path.join(tempRoot, 'markers');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(markerDir, { recursive: true });

  const fileA = path.join(repoDir, 'a.txt');
  const fileB = path.join(repoDir, 'b.txt');
  fs.writeFileSync(fileA, 'a1\n', 'utf8');
  fs.writeFileSync(fileB, 'b1\n', 'utf8');

  execFileSync('git', ['init'], { cwd: repoDir, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, windowsHide: true });
  execFileSync('git', ['add', 'a.txt', 'b.txt'], { cwd: repoDir, windowsHide: true });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, windowsHide: true });

  const makePayload = (tag: string) => {
    const markerPath = path.join(markerDir, `pwned-${tag}.txt`).replace(/\\/g, '/');
    const nodeExe = process.execPath.replace(/\\/g, '/');
    return `${nodeExe} -e "require('fs').writeFileSync('${markerPath}','1')"`;
  };

  // Config via [include] with space & slash in subsection names
  const extraCfgPath = path.join(tempRoot, 'extra.gitconfig');
  fs.writeFileSync(
    extraCfgPath,
    [
      `[filter "inc filter/x"]`,
      `\tclean = ${makePayload('inc-clean')}`,
      `\tsmudge = ${makePayload('inc-smudge')}`,
      `[diff "inc/y"]`,
      `\ttextconv = ${makePayload('inc-textconv')}`,
    ].join('\n'),
    'utf8',
  );

  execFileSync('git', ['config', 'filter.evil space/name.clean', makePayload('space-clean')], {
    cwd: repoDir,
    windowsHide: true,
  });
  execFileSync('git', ['config', 'include.path', extraCfgPath.replace(/\\/g, '/')], {
    cwd: repoDir,
    windowsHide: true,
  });

  fs.writeFileSync(
    path.join(repoDir, '.gitattributes'),
    'a.txt filter=evil/name\nb.txt diff=inc/y\n',
    'utf8',
  );
  fs.writeFileSync(fileA, 'a2\n', 'utf8');
  fs.writeFileSync(fileB, 'b2\n', 'utf8');

  // Verify buildSafeGitArgs discovers both spaced/slashed subsection names AND --includes
  const safeArgs = buildSafeGitArgs(repoDir, ['diff']);
  assert.equal(safeArgs.includes('filter.evil space/name.clean='), true, 'must disable filter with space and /');
  assert.equal(safeArgs.includes('filter.inc filter/x.clean='), true, 'must disable filter via --includes');
  assert.equal(safeArgs.includes('diff.inc/y.textconv='), true, 'must disable diff textconv via --includes');

  approveWorkspaceRoots(
    {
      dataDir: tempDataDir,
      workspaceId: 'ws-inc',
      name: 'Inc Repo',
      rootPath: repoDir,
      allowedReadRoots: ['a.txt', 'b.txt'],
      allowedDocRoots: ['a.txt', 'b.txt'],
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

  const mcpGit = inspectGitStateTool({ dataDir: tempDataDir, workspaceId: 'ws-inc' });
  assert.equal(mcpGit.ok, true);

  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="project-branch-inc-repo"]', { timeout: 15_000 });
  const tree = await page.evaluate(() => window.governance.getWorkspaceTree());
  if (!tree.ok) throw new Error('expected ok');
  const pid = tree.projects[0]!.projectId;

  const diffRes = await page.evaluate(
    (p: string) => window.governance.getProjectDiff({ projectId: p }),
    pid,
  );
  assert.equal(diffRes.ok, true);
  if (diffRes.ok) {
    assert.match(diffRes.diffText, /\+a2/);
    assert.match(diffRes.diffText, /\+b2/);
  }

  const pwnedFiles = fs.readdirSync(markerDir);
  assert.deepEqual(pwnedFiles, [], `Repo-configured git programs executed: ${pwnedFiles.join(', ')}`);
});
